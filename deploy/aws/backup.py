"""Region-bound S3 backup and isolated restore drill. Requires Python 3.9+."""
import base64
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import sys
import tarfile
from tempfile import TemporaryDirectory


REGIONS = {"cn": "cn-northwest-1", "us": "us-east-1"}
PART_BYTES = 64 * 1024 * 1024
REGIONAL_SCRIPT = str(Path(__file__).resolve().parents[1] / "backup-region.sh")
MEMBER = re.compile(r"backup-manifest\.json|botcamp\.sqlite|botcamp\.sqlite\.blobs/sha256/[a-f0-9]{2}/[a-f0-9]{2}/[a-f0-9]{64}\.blob")


class Failure(Exception):
    def __init__(self, code, stage, metrics=None):
        self.code, self.stage = code, stage
        self.metrics = metrics or {}


def require(condition, code, stage="config"):
    if not condition:
        raise Failure(code, stage)


def run(command, stage, env=None):
    # Keep paths, credentials and raw subprocess output out of the journal.
    result = subprocess.run(command, stdin=subprocess.DEVNULL, capture_output=True, env=env)
    if result.returncode:
        if b"AccessDenied" in result.stderr or b"Forbidden" in result.stderr:
            raise Failure("ACCESS_DENIED", stage)
        if b"PreconditionFailed" in result.stderr or b"ConditionalRequestConflict" in result.stderr:
            raise Failure("KEY_CONFLICT", stage)
        raise Failure("COMMAND_FAILED", stage)
    return result.stdout


class Bucket:
    def __init__(self):
        self.region = os.getenv("BOTCAMP_REGION", "")
        self.aws_region = os.getenv("AWS_REGION", "")
        self.name = os.getenv("BOTCAMP_BACKUP_BUCKET", "")
        self.owner = os.getenv("BOTCAMP_BACKUP_BUCKET_OWNER", "")
        require(REGIONS.get(self.region) == self.aws_region, "WRONG_REGION")
        require(re.fullmatch(r"[a-z0-9][a-z0-9-]{1,61}[a-z0-9]", self.name), "INVALID_BUCKET")
        require(re.fullmatch(r"[0-9]{12}", self.owner), "INVALID_OWNER")
        self.prefix = f"backups/{self.region}/"

    def call(self, operation, *args):
        raw = run(["aws", "s3api", operation, "--bucket", self.name, "--region", self.aws_region,
                   "--expected-bucket-owner", self.owner, "--output", "json", "--no-cli-pager",
                   "--no-cli-auto-prompt", *args], operation,
                  dict(os.environ, AWS_IGNORE_CONFIGURED_ENDPOINT_URLS="true"))
        return json.loads(raw or b"{}")

    def check(self):
        location = self.call("get-bucket-location")["LocationConstraint"]
        actual = "us-east-1" if location is None else location
        require(actual == self.aws_region, "WRONG_BUCKET_REGION", "get-bucket-location")
        settings = self.call("get-public-access-block")["PublicAccessBlockConfiguration"]
        require(all(settings.get(flag) is True for flag in (
            "BlockPublicAcls", "IgnorePublicAcls", "BlockPublicPolicy", "RestrictPublicBuckets"
        )), "PUBLIC_ACCESS_NOT_BLOCKED", "get-public-access-block")

    def upload(self, bundle, work, key, expected):
        # One multipart path also covers bundles exceeding the single PUT limit.
        require(expected[1] <= PART_BYTES * 10_000, "ARCHIVE_TOO_LARGE", "upload")
        start = self.call("create-multipart-upload", "--key", key, "--server-side-encryption",
                          "AES256", "--checksum-algorithm", "SHA256")
        request = ["--key", key, "--upload-id", start["UploadId"]]
        part = work / "part"
        parts = []
        try:
            with part.open("xb") as block:
                checksum = hashlib.sha256()

                def send():
                    nonlocal checksum
                    block.flush()
                    digest = base64.b64encode(checksum.digest()).decode("ascii")
                    number = len(parts) + 1
                    require(number <= 10_000, "ARCHIVE_TOO_LARGE", "upload")
                    result = self.call("upload-part", *request, "--part-number", str(number),
                                       "--body", str(part), "--checksum-sha256", digest)
                    require(result.get("ChecksumSHA256") == digest, "CHECKSUM_MISMATCH", "upload-part")
                    parts.append({"ETag": result["ETag"], "PartNumber": number, "ChecksumSHA256": digest})
                    block.seek(0)
                    block.truncate()
                    checksum = hashlib.sha256()

                def write(data):
                    remaining = memoryview(data)
                    while remaining:
                        n = min(PART_BYTES - block.tell(), len(remaining))
                        block.write(remaining[:n])
                        checksum.update(remaining[:n])
                        remaining = remaining[n:]
                        if block.tell() == PART_BYTES:
                            send()

                require(stream_bundle(bundle, write) == expected, "ARCHIVE_CHANGED", "upload")
                if block.tell():
                    send()
            manifest = work / "parts.json"
            manifest.write_text(json.dumps({"Parts": parts}), encoding="utf-8")
            result = self.call("complete-multipart-upload", *request, "--multipart-upload",
                               "file://" + str(manifest), "--if-none-match", "*")
            require(result.get("Key") == key and result.get("Bucket") == self.name,
                    "INVALID_RECEIPT", "complete-multipart-upload")
            return len(parts)
        except Exception:
            try:
                self.call("abort-multipart-upload", *request)
            except Exception:
                # The bucket lifecycle also expires incomplete uploads after interrupted jobs.
                pass
            raise


def sha256(path):
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        while block := stream.read(1024 * 1024):
            digest.update(block)
    return digest.hexdigest()


def stream_bundle(bundle, consume=None):
    # The existing object key includes the complete SHA-256. Hash a deterministic stream,
    # then replay the same verified snapshot to S3, never the changing production files.
    digest = hashlib.sha256()

    class Sink:
        size = 0

        def tell(self):
            return self.size

        def write(self, data):
            digest.update(data)
            self.size += len(data)
            if consume is not None:
                consume(data)
            return len(data)

    def files(directory):
        for path in sorted(directory.iterdir()):
            kind = path.lstat().st_mode
            if stat.S_ISDIR(kind):
                yield from files(path)
            else:
                require(stat.S_ISREG(kind), "INVALID_BUNDLE", "export")
                yield path

    sink = Sink()
    with tarfile.open(fileobj=sink, mode="w", format=tarfile.PAX_FORMAT) as output:
        for path in files(bundle):
            name = path.relative_to(bundle).as_posix()
            require(MEMBER.fullmatch(name), "INVALID_BUNDLE", "export")
            with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW), "rb") as source:
                metadata = os.fstat(source.fileno())
                require(stat.S_ISREG(metadata.st_mode) and metadata.st_nlink == 1, "INVALID_BUNDLE", "export")
                entry = tarfile.TarInfo(name)
                entry.mode, entry.size = 0o600, metadata.st_size
                output.addfile(entry, source)
                output.members.clear()  # No links. Do not retain one TarInfo per attachment.
    return digest.hexdigest(), sink.size


def snapshot(bucket, work, checkpoint):
    run(["bash", REGIONAL_SCRIPT], "snapshot", dict(os.environ, BOTCAMP_REGION_BACKUP_ROOT=str(work)))
    bundle, = (work / bucket.region).iterdir()
    stamp = re.fullmatch(r"([0-9]{8}T[0-9]{6}Z)-[A-Za-z0-9]{8}", bundle.name)
    require(stamp and not bundle.is_symlink() and (bundle / "botcamp.sqlite").is_file()
            and (bundle / "backup-manifest.json").is_file(),
            "INVALID_BUNDLE", "export")
    digest, size = stream_bundle(bundle)
    meta = json.loads((bundle / "backup-manifest.json").read_bytes())
    receipt = dict(created_at=meta["created_at"], db_sha256=meta["db_sha256"], db_bytes=meta["db_bytes"],
                   blob_bytes=meta["blob_total_bytes"], blob_count=meta["blob_count"])
    if checkpoint:
        tool = str(Path(__file__).with_name("reconcile.py"))
        summary = json.loads(run([sys.executable, "-I", tool, "export", str(bundle)], "checkpoint"))
        require(summary.get("ok") and summary["site"] == bucket.region, "INVALID_SUMMARY", "checkpoint")
        for direction in ("inbound", "outbound"):
            require(summary[direction]["pending"] == 0, "QUEUE_NOT_DRAINED", "checkpoint")
            require(summary[direction]["gaps"] == 0, "RECEIPT_GAP", "checkpoint")
        receipt["summary"] = summary
    key = bucket.prefix + stamp[1] + "-" + digest + ".tar"
    parts = bucket.upload(bundle, work, key, (digest, size))
    return dict(event="botcamp_s3_backup_uploaded", key=key, sha256=digest, bytes=size, parts=parts, **receipt)


def unpack(archive, bundle):
    # Copy only known regular files. Ignore archive owner/mode and reject links and duplicate entries.
    bundle.mkdir(mode=0o700)
    with tarfile.open(archive, "r:") as data:
        for entry in data:
            require(entry.type in (tarfile.REGTYPE, tarfile.AREGTYPE) and not entry.issparse()
                    and MEMBER.fullmatch(entry.name), "INVALID_ARCHIVE", "unpack")
            target = bundle / entry.name
            target.parent.mkdir(parents=True, exist_ok=True)
            with data.extractfile(entry) as source, target.open("xb") as output:
                shutil.copyfileobj(source, output)


def download(bucket, key, target):
    match = re.fullmatch(bucket.prefix + r"[0-9]{8}T[0-9]{6}Z-([a-f0-9]{64})\.tar", key)
    require(match, "INVALID_KEY")
    require(target.is_absolute() and target.parent.is_dir() and not os.path.lexists(target)
            and "," not in str(target), "INVALID_DESTINATION")
    require(os.getenv("BOTCAMP_IMAGE") and os.getenv("BOTCAMP_PEER_URL"), "INVALID_VERIFIER")
    bucket.check()
    with TemporaryDirectory(prefix=".botcamp-download-", dir=target.parent) as temp:
        archive = Path(temp) / "snapshot.tar"
        bundle = Path(temp) / "bundle"
        bucket.call("get-object", "--key", key, "--checksum-mode", "ENABLED", str(archive))
        require(sha256(archive) == match[1], "CHECKSUM_MISMATCH", "download")
        unpack(archive, bundle)
        run(["bash", REGIONAL_SCRIPT, "--verify-offline", str(bundle)], "verify")
        # Reserve a new, private destination before publishing. Never switch the live gateway.
        target.mkdir(mode=0o700)
        bundle.rename(target)
        return dict(event="botcamp_s3_backup_verified", key=key, sha256=match[1],
                    bytes=archive.stat().st_size, directory=str(target))


def staging_root():
    root = Path(os.getenv("BOTCAMP_REGION_BACKUP_ROOT", ""))
    require(root.is_absolute() and root != Path("/") and ".." not in root.parts
            and not root.is_symlink(), "INVALID_BACKUP_ROOT")
    return root


def capacity(root):
    # Measure /tmp and the live database mount in the container as well as both host filesystems.
    # The first probe may run before the staging directory exists. Do not create it for monitoring.
    stage = root
    while not stage.exists():
        stage = stage.parent
    require(stage.is_dir(), "INVALID_BACKUP_ROOT")
    probe = json.loads(run(["bash", REGIONAL_SCRIPT, "--capacity"], "capacity"))
    for name in ("db_bytes", "blob_bytes", "blob_count", "block_size", "temp_free", "live_free"):
        require(type(probe.get(name)) is int and probe[name] >= 0, "INVALID_CAPACITY_PROBE", "capacity")
    root_free = min(shutil.disk_usage("/").free, probe["temp_free"])
    data_free = min(shutil.disk_usage(stage).free, probe["live_free"])
    shared = stage.stat().st_dev == os.stat("/").st_dev
    block = max(probe["block_size"], os.statvfs(stage).f_frsize, 4096)
    # Include file rounding, up to two sharding directories per blob, manifest and checksums.
    estimate = probe["db_bytes"] + probe["blob_bytes"] + (3 * probe["blob_count"] + 8) * block
    reserve = max(512 * 1024 * 1024, estimate // 5)
    root_need = estimate + reserve
    data_need = estimate + PART_BYTES + reserve
    if shared:
        # Container scratch overlaps the host copy. Multipart scratch comes only after export.
        root_need = data_need = estimate + max(estimate, PART_BYTES) + reserve
    return dict(capacity_ok=int(root_free >= root_need and data_free >= data_need),
                snapshot_estimate_bytes=estimate, reserve_bytes=reserve, shared_volume=shared,
                root_free_bytes=root_free, data_free_bytes=data_free,
                root_required_bytes=root_need, data_required_bytes=data_need)


def upload(bucket, checkpoint):
    root = staging_root()
    root.mkdir(mode=0o700, parents=True, exist_ok=True)
    # Prevent overlapping snapshots without creating a lockfile on the live volume.
    fd = os.open(root, os.O_DIRECTORY | os.O_RDONLY | os.O_NOFOLLOW)
    try:
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise Failure("BACKUP_BUSY", "lock")
        metrics = capacity(root)
        if not metrics["capacity_ok"]:
            raise Failure("INSUFFICIENT_SPACE", "capacity", metrics)
        bucket.check()
        with TemporaryDirectory(prefix=".botcamp-upload-", dir=root) as temp:
            return dict(**snapshot(bucket, Path(temp), checkpoint), **metrics)
    finally:
        os.close(fd)


def main(args):
    os.umask(0o077)
    if args == ["capacity"]:
        return dict(ok=True, event="botcamp_backup_capacity", **capacity(staging_root()))
    require(args in (["upload"], ["upload", "--checkpoint"]) or (len(args) == 3 and args[0] == "download"),
            "INVALID_ARGUMENTS")
    bucket = Bucket()
    result = upload(bucket, len(args) == 2) if args[0] == "upload" else download(bucket, args[1], Path(args[2]))
    return dict(ok=True, region=bucket.region, aws_region=bucket.aws_region, bucket=bucket.name, **result)


if __name__ == "__main__":
    try:
        print(json.dumps(main(sys.argv[1:])))
    except Exception as error:
        failure = error if isinstance(error, Failure) else Failure(type(error).__name__, "local")
        print(json.dumps(dict(ok=False, event="botcamp_s3_backup_failed",
                              code=failure.code, stage=failure.stage, **failure.metrics)))
        sys.exit(1)
