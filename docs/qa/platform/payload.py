"""Check trusted release bytes before running or extracting a portable bundle."""
import argparse
import hashlib
import json
import os
import platform
import posixpath
import re
import tarfile
from pathlib import Path, PurePosixPath


# Public historical release files, checked against their respective manifests.
# Never learn these pins from a candidate package or the archive under test.
LEGACY = {
    "1.7.0": "a77dc404913c15f06abdcf3b9cf928552019ea3b4cdd72d4aa1e03d21c6bf950",
    "1.7.3": "555ba4ffe1f2e26919538adf7f2183e54096d4ec3d8d40c28d93cc489c68a4a9",
}


def require(condition, message):
    if not condition:
        raise ValueError(message)


def check_documentation(name, source, bundled, members, prefix):
    """Check every byte against the source, allowing only the portable link policy."""
    def substitute(match):
        target, suffix = match.groups()
        if not target or target.startswith("/") or re.match(r"[a-zA-Z][\w+.-]*:", target):
            return match[0]
        # These guides always point to the matching revision, even when
        # individual files are also included for use by offline tools.
        aws = re.match(r"^(?:\./)?(?:deploy/)?aws/", target)
        if aws:
            path = "deploy/aws/" + target[aws.end():]
        elif target.startswith("./docs/"):
            path = target[2:]
        else:
            path = posixpath.normpath(posixpath.join(posixpath.dirname(name), target))
            require(path != ".." and not path.startswith("../"), f"Link outside source tree in {name}")
            if path in members:
                return match[0]
        return "](" + prefix + path + suffix + ")"

    expected = re.sub(r"\]\(([^\s)#?]*)([?#][^\s)]*|)\)", substitute, source.decode())
    require(expected.encode() == bundled, f"Portable documentation differs from source: {name}")


def source_inputs(repo, files, tracked):
    """Only send regular files checked against the selected commit to WSL."""
    result = bytearray()
    for name in sorted(files):
        path = repo / name
        require(name in tracked and path.resolve() == path and path.is_file(),
                f"Missing or untracked source input: {name}")
        result.extend(name.encode() + b"\0")
    return result


def native_platform():
    system = platform.system()
    release = platform.release().lower()
    if system == "Linux":
        if "microsoft" in release:
            return "wsl2" if "wsl2" in release else "unknown"
        return "linux"
    return "macos" if system == "Darwin" else "unknown"


def candidate():
    target = os.environ.get("BOTCAMP_QA_PLATFORM")
    require(target in ("linux", "macos", "wsl2") and target == native_platform(),
            f"Wrong platform. Expected {target}, observed {native_platform()}")
    version = os.environ.get("BOTCAMP_RELEASE_VERSION", "")
    require(re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+(?:-(?:preview|rc)\.[0-9]+)?", version),
            "Set BOTCAMP_RELEASE_VERSION to the exact requested version")
    return version


def sha(data):
    return hashlib.sha256(data).hexdigest()


def checked_file(directory, name, expected):
    path = directory / name
    require(path.is_file() and not path.is_symlink() and path.stat().st_size > 0, f"Missing {name}")
    digest = sha(path.read_bytes())
    require(expected == digest, f"SHA-256 mismatch for {name}")
    return digest


def manifest(directory, expected):
    path = directory / "SHA256SUMS.txt"
    checked_file(directory, path.name, expected)
    entries = {}
    for line in path.read_text().splitlines():
        match = re.fullmatch(r"([a-f0-9]{64})  ([a-zA-Z0-9._-]+)", line)
        require(match and match[2] not in entries, "Invalid checksum line or duplicate filename")
        entries[match[2]] = match[1]
    return entries


def verify(directory, version):
    pin = os.environ.get("BOTCAMP_MANIFEST_SHA256")
    entries = manifest(directory, pin)
    archive = f"BotCamp-{version}-portable.tar.gz"
    installer = "install-cloud-or-cli.sh"
    for name in (archive, installer):
        checked_file(directory, name, entries.get(name))
    with tarfile.open(directory / archive, "r:gz") as package:
        root = archive.removesuffix(".tar.gz")
        for name, expected in [("VERSION", (version + "\n").encode()),
                               ("scripts/" + installer, (directory / installer).read_bytes())]:
            member = package.getmember(root + "/" + name)
            require(member.isfile() and package.extractfile(member).read() == expected,
                    f"Archive contents disagree with {name}")
    print(json.dumps(dict(platform=native_platform(), version=version, manifest=pin,
                          archive=entries[archive], installer=entries[installer],
                          diagnostic=os.environ.get("BOTCAMP_QA_DIAGNOSTIC") == "1")))
    return directory / archive


def compare(archive, application_sha256=None, payload_sha256=None):
    """Compare unpacked files across builds, ignoring tar order and timestamps."""
    prefix = archive.name.removesuffix(".tar.gz")
    entries = {}
    with tarfile.open(archive, "r|gz") as package:
        for item in package:
            path = PurePosixPath(item.name).relative_to(prefix)
            require(".." not in path.parts and str(path) not in entries, "Invalid archive path")
            if item.isdir():
                continue
            if item.issym():
                require(not item.linkname.startswith("/"), "Absolute link in portable bundle")
                value = ["link", item.linkname]
            else:
                require(item.isfile(), "Invalid entry in portable bundle")
                value = ["executable" if item.mode & 0o111 else "file", sha(package.extractfile(item).read())]
            entries[str(path)] = value

    own = {p: value for p, value in entries.items() if not p.startswith("node_modules/")}
    dist = {p: value for p, value in own.items() if "/dist/" in p}
    require(dist, "Missing application output")
    for name, files, expected in [("dist", dist, None), ("application", own, application_sha256),
                                  ("payload", entries, payload_sha256)]:
        digest = sha(json.dumps(files, sort_keys=True, separators=(",", ":")).encode())
        print(name, len(files), digest)
        if expected is not None:
            require(digest == expected, name + " SHA-256 mismatch")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    parser.add_argument("--application-sha256")
    parser.add_argument("--payload-sha256")
    args = parser.parse_args()
    compare(verify(args.directory, candidate()), args.application_sha256, args.payload_sha256)
