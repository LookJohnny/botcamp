"""Compare signed regional backup receipts. No user session, WAN file copy or remote write command."""
from datetime import datetime
import fcntl
import json
import os
from pathlib import Path
import re
import subprocess
import sys
from tempfile import NamedTemporaryFile
import time

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from reconcile import HEX, PEER, Invalid, check, fingerprint, read_json, validate_site
from backup import Bucket, Failure

MAX_SKEW = 900
MAX_AGE = 6 * 3600


def write(path, data, public=False):
    with NamedTemporaryFile(dir=path.parent, delete=False, mode="w") as temp:
        json.dump(data, temp, separators=(",", ":"))
        temp.flush()
        if public:
            os.fchmod(temp.fileno(), 0o644)
        os.fsync(temp.fileno())
    os.replace(temp.name, path)


def execute(command, timeout):
    result = subprocess.run(command, capture_output=True, stdin=subprocess.DEVNULL, timeout=timeout)
    try:
        data = json.loads(result.stdout)
    except ValueError:
        raise Invalid("NO_RECEIPT") from None
    check(isinstance(data, dict), "NO_RECEIPT")
    if result.returncode or data.get("ok") is not True:
        if data.get("code") in ("QUEUE_NOT_DRAINED", "RECEIPT_GAP", "INSUFFICIENT_SPACE", "BACKUP_BUSY", "ACCESS_DENIED"):
            raise Invalid(data["code"])
        raise Invalid("COMMAND_FAILED")
    return data


def probe(site, enabled):
    args = ["docker", "compose", "-p", "botcamp-" + site, "-f", str(HERE.parent / "docker-compose.region.yml"),
            "-f", str(HERE / "compose.yml"), "exec", "-T", "api", "node", "services/api/dist/cli.js", "region-probe"]
    result = execute(args + (["--checkpoint"] if enabled else []), 20)
    check(result["event"] == "botcamp_peer_verified" and result["region"] == site
          and result["peer"] == PEER[site], "WRONG_SITE")
    return result


def projection(local, matched=None):
    summary = validate_site(local["summary"], local["site"])
    directions = [summary["outbound"], summary["inbound"]]
    if local["site"] == "us":
        directions.reverse()
    # Hash in canonical CN -> US, US -> CN order. The peer never sees keys, buckets or counts.
    proof = fingerprint(["receipts-v1", summary["pair_sha256"], summary["protocol"], *directions])
    ref = fingerprint([local["site"], local["key"], local["at"], proof])
    return dict(id=ref, proof=proof, at=local["at"], matched=matched)


def capture(root, bucket):
    started = int(time.time())
    receipt = execute(["bash", str(HERE / "backup.sh"), "upload", "--checkpoint"], 4 * 3600)
    check(receipt["event"] == "botcamp_s3_backup_uploaded" and receipt["region"] == bucket.region
          and receipt["aws_region"] == bucket.aws_region and receipt["bucket"] == bucket.name, "WRONG_SITE")
    check(HEX.fullmatch(receipt["sha256"]) and re.fullmatch(bucket.prefix + r"[0-9]{8}T[0-9]{6}Z-"
          + receipt["sha256"] + r"\.tar", receipt["key"]), "INVALID_BACKUP")
    created = datetime.fromisoformat(receipt["created_at"].replace("Z", "+00:00"))
    check(created.tzinfo is not None and -120 <= time.time() - created.timestamp() < MAX_AGE, "BAD_TIMESTAMP")
    # Count from before the snapshot, not from the end of a potentially slow blob copy.
    local = dict(site=bucket.region, at=min(started, int(created.timestamp())), key=receipt["key"], summary=receipt["summary"])
    public = projection(local)
    write(root / "candidate.json", local)
    write(root / "exchange" / "latest.json", public, public=True)
    return dict(ok=True, event="botcamp_checkpoint_uploaded", key=local["key"], sha256=receipt["sha256"],
                created_at=receipt["created_at"], region=bucket.region)


def match(root, bucket, peer, now):
    check(peer is not None, "WAITING_FOR_PEER")
    check(type(peer["at"]) is int and HEX.fullmatch(peer["id"]) and HEX.fullmatch(peer["proof"]), "INVALID_PEER")
    local = read_json(root / "candidate.json")
    check(local["site"] == bucket.region, "WRONG_SITE")
    path = root / "exchange" / "latest.json"
    own = read_json(path)
    check(own == projection(local, own["matched"]), "STALE_PUBLICATION")
    check(abs(own["at"] - peer["at"]) <= MAX_SKEW and
          all(-120 <= now - stamp <= MAX_AGE for stamp in (own["at"], peer["at"])), "OUTSIDE_WINDOW")
    check(own["proof"] == peer["proof"] and own["id"] != peer["id"], "RECEIPT_MISMATCH")
    pair_id = fingerprint([own["id"], peer["id"]] if bucket.region == "cn" else [peer["id"], own["id"]])
    record = dict(site=bucket.region, pair_id=pair_id, key=local["key"], proof=own["proof"],
                  at=min(own["at"], peer["at"]))
    if own["matched"] != pair_id:
        # A durable local index must exist before acknowledging the pair to the other site.
        bucket.check()
        target = bucket.prefix + "pairs/" + pair_id + ".json"
        with NamedTemporaryFile(dir=root) as temp:
            content = json.dumps(record, sort_keys=True).encode()
            temp.write(content)
            temp.flush()
            try:
                bucket.call("put-object", "--key", target, "--body", temp.name,
                            "--server-side-encryption", "AES256", "--if-none-match", "*")
            except Failure as error:
                # A lost acknowledgement cannot be distinguished from a conflicting
                # object using the host's write-only role. Require a new capture.
                if error.code == "KEY_CONFLICT":
                    raise Invalid("INDEX_CONFLICT") from None
                raise
        write(path, projection(local, pair_id), public=True)
    check(peer.get("matched") == pair_id, "WAITING_FOR_PEER_INDEX")
    verified = root / "verified.json"
    # A broken local cache cannot certify an old backup or block renewal.
    # Reach this point only after both private indexes were acknowledged.
    try:
        current = read_json(verified)
    except (Invalid, ValueError):
        current = None
    if current != record:
        write(verified, record)
    return pair_id


def verified_age(path, bucket, now):
    marker = read_json(path)
    check(isinstance(marker, dict) and set(marker) == {"site", "at", "proof", "pair_id", "key"}
          and marker["site"] == bucket.region and type(marker["at"]) is int and 0 < marker["at"] <= now + 120
          and HEX.fullmatch(marker["proof"]) and HEX.fullmatch(marker["pair_id"])
          and re.fullmatch(bucket.prefix + r"[0-9]{8}T[0-9]{6}Z-[0-9a-f]{64}\.tar", marker["key"]),
          "INVALID_MARKER")
    return max(0, (now - marker["at"]) // 3600)


def observe(root, bucket, enabled):
    now = int(time.time())
    result = dict(ok=True, event="botcamp_peer_observed", peer_ok=0, peer_ms=0, pair_age_hours=999,
                  status="PEER_UNCONFIRMED")
    try:
        remote = probe(bucket.region, enabled)
        result.update(peer_ok=1, peer_ms=int(remote["elapsed_ms"]), status="DISABLED")
        if enabled:
            # Read without the capture lock for health. Never block metrics on an upload.
            with (root / "pair.lock").open("a") as lock:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                if (root / "candidate.json").is_file():
                    result["pair_id"] = match(root, bucket, remote["checkpoint"], now)
                    result["status"] = "MATCHED"
                else:
                    result["status"] = "WAITING_FOR_LOCAL"
    except BlockingIOError:
        result["status"] = "UPLOADING"
    except Invalid as error:
        result["status"] = str(error)
    except (OSError, ValueError, KeyError, TypeError, Failure, subprocess.TimeoutExpired):
        result["status"] = "INDEX_FAILED" if result["peer_ok"] else "PEER_UNCONFIRMED"
    if enabled and (root / "verified.json").exists():
        try:
            result["pair_age_hours"] = verified_age(root / "verified.json", bucket, now)
        except (Invalid, OSError, ValueError, KeyError, TypeError):
            result["status"] = "INVALID_MARKER"
    return result


def main(args):
    check(args in (["capture"], ["observe"]), "INVALID_ARGUMENTS")
    bucket = Bucket()
    enabled = os.getenv("BOTCAMP_PAIRED_CHECKPOINTS") == "1"
    stage = Path(os.environ["BOTCAMP_REGION_BACKUP_ROOT"])
    check(stage.is_absolute() and stage.parent != Path("/"), "INVALID_ROOT")
    root = stage.parent / "checkpoints"
    if args == ["observe"]:
        return observe(root, bucket, enabled)
    check(enabled, "NOT_ENABLED")
    check((root / "exchange").is_dir(), "INVALID_ROOT")
    with (root / "pair.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        return capture(root, bucket)


if __name__ == "__main__":
    os.umask(0o077)
    try:
        print(json.dumps(main(sys.argv[1:])))
    except Exception as error:
        code = str(error) if isinstance(error, Invalid) else "CHECKPOINT_FAILED"
        print(json.dumps(dict(ok=False, event="botcamp_checkpoint_failed", code=code)))
        sys.exit(1)
