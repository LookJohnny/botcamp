"""Compare portable builds across hosts without relying on tar entry order or timestamps."""
import hashlib
import json
import sys
import tarfile
from pathlib import Path, PurePosixPath

archive = Path(sys.argv[1])
prefix = archive.name.removesuffix(".tar.gz")
entries = {}
with tarfile.open(archive, "r|gz") as package:
    for item in package:
        path = PurePosixPath(item.name).relative_to(prefix)
        if item.isdir():
            continue
        assert ".." not in path.parts and str(path) not in entries
        if item.issym():
            assert not item.linkname.startswith("/")
            value = ["link", item.linkname]
        else:
            assert item.isfile(), item.name
            value = ["executable" if item.mode & 0o111 else "file",
                     hashlib.sha256(package.extractfile(item).read()).hexdigest()]
        entries[str(path)] = value

def digest(files):
    data = json.dumps(files, sort_keys=True, separators=(",", ":")).encode()
    return hashlib.sha256(data).hexdigest()

own = {p: value for p, value in entries.items() if not p.startswith("node_modules/")}
dist = {p: value for p, value in own.items() if "/dist/" in p}
print("Application outputs", len(dist), digest(dist))
print("Application and packaging", len(own), digest(own))
print("Entire payload including dependencies", len(entries), digest(entries))

assert digest(own) == "4b8533ba8a6f6bc92050e0b79f4f2a94dc6a48d9948ba72d5793fca97065df52"
if digest(entries) != "4ca47912f8c14c484af17799d6d045584c6fd47968c5f06904f4e6db6c0f8961":
    print("Platform dependency trees differ. Record this as a separate Linux build.")
