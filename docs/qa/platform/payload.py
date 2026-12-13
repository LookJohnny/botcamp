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

assert digest(own) == "a2becd910f6f48750d2f29975855c9cf15bc57f20fc3f47e2c05501d07de6766"
if digest(entries) != "d5819b9ccae8da3af514255343c78d894d29250d89fee116f1e73d0c714a5c99":
    print("Platform dependency trees differ. Record this as a separate Linux build.")
