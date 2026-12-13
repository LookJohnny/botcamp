"""Linux-only diagnostics. Neither the macOS test count nor acceptance status changes."""
import argparse
import hashlib
import io
import json
import os
from pathlib import Path
import shlex
import subprocess
import tarfile

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[3]
CANDIDATE = json.loads((HERE.parent / "H07/candidate.json").read_text())
SWIFT = "swift@sha256:5910655d205a5a54b0b9efdf72c4066a8de1932513fdc81793e2544b5d5a0709"
BASH = "bash@sha256:c96e207d53f6a1cd1758e53319fb534940b0715547f0db50b498e36db743015a"


def docker(image, cmd, payload=None):
    # The test runners receive no host mounts, network, credentials or writable image.
    env = {k: v for k, v in os.environ.items() if k not in {
        "DOCKER_CONTEXT", "DOCKER_HOST", "DOCKER_TLS", "DOCKER_TLS_VERIFY", "DOCKER_CERT_PATH"}}
    return subprocess.run([
        "docker", "--host=unix:///var/run/docker.sock", "run", "--rm", "--network", "none",
        "--platform", "linux/amd64", "--read-only", "--cap-drop", "ALL", "--user", "1000:1000",
        "--tmpfs", "/tmp:rw,exec,nosuid,nodev,size=1g", "--workdir", "/tmp", "-e", "HOME=/tmp",
        "-i", "--entrypoint", "/bin/sh", image, "-ec", cmd,
    ], input=payload, check=True, env=env, stdout=subprocess.PIPE, timeout=180).stdout


def archive(files):
    data = io.BytesIO()
    with tarfile.open(fileobj=data, mode="w") as tar:
        for name, body in files.items():
            member = tarfile.TarInfo(name)
            member.size = len(body)
            tar.addfile(member, io.BytesIO(body))
    return data.getvalue()


def source_file(name):
    return subprocess.check_output(["git", "show", CANDIDATE["source"] + ":" + name], cwd=ROOT)


def launcher():
    diag = CANDIDATE["linux_diagnostic"]
    bundle = ROOT / diag["directory"]
    files = {}
    for name, digest in [(diag["archive"], diag["archive_sha256"]),
                         ("SHA256SUMS.txt", diag["manifest_sha256"])]:
        raw = (bundle / name).read_bytes()
        if hashlib.sha256(raw).hexdigest() != digest:
            raise ValueError("H07 digest mismatch: " + name)
        files[name] = raw
    files["bash.tar"] = docker(BASH, "cd / && tar -chf - usr/local/bin/bash usr/lib/libncursesw.so.6")
    for name in ["scripts/stage-desktop-runtime.ts", "scripts/verify-desktop-runtime.ts",
                 "docs/a2a-openapi-v1.json"]:
        files[name] = source_file(name)
    files["linux-argv.mjs"] = (HERE / "linux-argv.mjs").read_bytes()
    print(docker(CANDIDATE["docker"]["packaged_id"], """
        tar -xf -
        tar -xf bash.tar
        tar -xzf BotCamp-*-portable.tar.gz
        version=""" + shlex.quote(CANDIDATE["version"]) + """
        node linux-argv.mjs "$version"
        cd "BotCamp-$version-portable"
        node /tmp/scripts/stage-desktop-runtime.ts /tmp/Resources
        chmod -R a-w /tmp/Resources
        cd /tmp/Resources/app
        test ! -w .
        mkdir /tmp/smoke
        ../runtime/bin/node /tmp/scripts/verify-desktop-runtime.ts /tmp/smoke
        echo 'PASS L7 Linux read-only resource staging and verification'
    """, archive(files)).decode(), end="")


def swift_fixture():
    # Compile actual Foundation and POSIX functions from the frozen source, never
    # pretending Linux can run Cocoa, WebKit, LaunchServices or macOS signing.
    source = source_file("desktop/macos/BotCampMain.swift").decode()

    def section(start, end):
        i = source.index(start)
        return source[i:source.index(end, i)]

    lock = section("private enum DesktopInstance", "  static func runningApp()")
    lock += section("  static func claim()", "  static func reopen()") + "}\n"
    lock = lock.replace("/private/tmp/", "/tmp/").replace(", runningApp() == nil", "")
    return "\n".join([
        "import Foundation\nimport Glibc",
        section("struct DesktopConfig:", "private func canonicalSecurityOrigin"),
        section("private func loadDesktopConfig", "private func isLoopbackPortOccupied"),
        section("private func defaultDataDirectory", "private enum DesktopInstance"),
        section("private struct BlobExport", "final class BotCampAppDelegate")
        .replace("Darwin.rename(", "Glibc.rename("),
        lock,
        "enum TestStop: Error { case afterConfig }",
        section("private func runHeadlessSelfTest", "    let supervisor = try RuntimeSupervisor(selfTestDirectory:"),
        # Stop precisely after the real cloud/local config round trip. Only the
        # expected injected failure can pass. Earlier failures remain failures.
        "    throw TestStop.afterConfig\n  } catch TestStop.afterConfig { return 71 } catch { return 72 }\n}",
        (HERE / "linux-foundation.swift").read_text(),
    ]).encode()


def foundation():
    print(docker(SWIFT, """
        tar -xf -
        swiftc --version
        swiftc -swift-version 5 -module-cache-path /tmp/modules main.swift -o /tmp/test
        /tmp/test downloads
        for variation in default spaces desktop alias explicit existing; do
          mkdir -p /tmp/$variation/tmp
          HOME=/tmp/$variation XDG_DATA_HOME=/tmp/$variation/data TMPDIR=/tmp/$variation/tmp \
            /tmp/test config "$variation"
        done
        echo 'PASS L5 native Linux Foundation configuration, six paths with injected stop'
        children=""
        for i in 0 1 2 3; do
          HOME=/tmp/w$i BOTCAMP_DESKTOP_DATA_DIR=/tmp/w$i /tmp/test lock "$i" &
          children="$children $!"
        done
        n=0
        until [ "$(find /tmp -name 'result-*' | wc -l)" -eq 4 ]; do
          n=$((n + 1))
          [ "$n" -lt 200 ] || exit 1
          sleep 0.05
        done
        touch /tmp/release
        for pid in $children; do wait "$pid"; done
        [ "$(grep -lx primary result-* | wc -l)" -eq 1 ]
        [ "$(grep -lx duplicate result-* | wc -l)" -eq 3 ]
        workspace=$(find /tmp -name desktop.lock -printf '%h')
        [ -d "$workspace" ]
        BOTCAMP_DESKTOP_DATA_DIR="$workspace" /tmp/test lock restart
        grep -qx primary result-restart
        echo 'PASS L6 four Linux processes, one primary, three duplicates, same workspace restart'
    """, archive({"main.swift": swift_fixture()})).decode(), end="")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("part", choices=["launcher", "foundation"])
    args = parser.parse_args()
    print("Linux diagnostic:", CANDIDATE["local_evidence_id"], flush=True)
    if args.part == "launcher":
        launcher()
    else:
        foundation()
