"""Summarize this runner's isolated checks without crediting unavailable integrations."""
import argparse
import json
import os
from pathlib import Path
import re
from payload import native_platform, require


def vitest(log):
    # Vitest 5's CI reporter. Reject unknown formats, incomplete totals and empty runs.
    match = re.search(r"^\s*Tests\s+([1-9][0-9]*) passed(?: \| ([0-9]+) skipped)? \(([0-9]+)\)\s*$", log, re.M)
    require(match, "Missing or unsuccessful Vitest totals")
    passed, skipped, total = (int(v or 0) for v in match.groups())
    require(passed + skipped == total, "Inconsistent Vitest counts")
    return passed, skipped


def tap(log):
    counts = dict(re.findall(r"^# (tests|pass|fail|cancelled|skipped|todo) ([0-9]+)$", log, re.M))
    require(int(counts.get("pass", 0)) > 0 and counts.get("tests") == counts["pass"]
            and all(counts.get(k) == "0" for k in ("fail", "cancelled", "skipped", "todo")),
            "Missing, skipped or unsuccessful Node tests")
    return int(counts["pass"])


def postgres(log):
    require(re.search(r"initdb \(PostgreSQL\) 17\.", log), "Expected PostgreSQL 17")
    require(not re.search("skipping live|binaries .*not found|static .*gate passed", log, re.I),
            "PostgreSQL 17 live assertions skipped")
    passed, skipped = vitest(log)
    require(passed >= 5 and skipped == 0 and "step7-live-postgres-rls.test.ts" in log
            and "v09-step5-scoped-grants-and-dual-storage.test.ts" in log, "Missing PG17 tests")
    require(tap(log) >= 3 and "migrates all regional tables" in log, "Missing regional import")


def regions(log):
    for step in ("cn offline", "cn retry", "us return", "cn verify", "us verify"):
        require(step + " passed" in log.splitlines(), "Missing " + step + " result")
    receipts = [json.loads(line) for line in log.splitlines()
                if line.startswith("{") and '"botcamp_receipts_matched"' in line]
    require(len(receipts) == 1 and receipts[0].get("ok") is True and receipts[0].get("protocol") == 2
            and receipts[0].get("cn_to_us") == receipts[0].get("us_to_cn") == 3,
            "Missing matching v2 receipts")


def summary(kind, directory):
    def read(step):
        require(os.getenv("QA_" + step.upper()) == "success", step + " failed or did not run")
        path = directory / ("botcamp-" + step + ".log")
        require(path.is_file(), "Missing " + step + " log")
        return re.sub(r"\x1b\[[0-9;]*m", "", path.read_text())

    print("### Isolated Linux checks")
    print("- SKIP live agy and models — no approved account, model or paid calls in CI.")
    print("- SKIP physical devices and real participants — dedicated H11 sessions required.")
    require(native_platform() == "linux", "Expected native Linux runner")
    if kind == "regions":
        print("- SKIP PG17 import — this drill uses SQLite. The push job checks the separate import fixture.")
        regions(read("regions"))
        print("- PASS isolated CN/US, outage, replay and matched backup receipts (3 each way).")
        return

    if os.getenv("GITHUB_EVENT_NAME") == "pull_request":
        print("- SKIP live PostgreSQL 17 — isolated DB job runs on push only.")
    passed, skipped = vitest(read("check"))
    print(f"- Vitest reported {passed} passed, {skipped} skipped. Includes fallback checks.")
    pair = read("pair")
    count = tap(pair)
    require(count >= 2 and "two HTTPS gateways" in pair and "HTTPS pilot" in pair,
            "Required gateway or ingress drill missing")
    print(f"- Local pair and HTTPS rollback tests passed — {count}.")
    if os.getenv("GITHUB_EVENT_NAME") != "pull_request":
        postgres(read("pg17"))
        print("- PASS isolated PostgreSQL 17 RLS and regional import.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("kind", choices=("ci", "regions"))
    parser.add_argument("directory", type=Path)
    args = parser.parse_args()
    try:
        summary(args.kind, args.directory)
    except ValueError as error:
        print("- FAIL", error)
        raise SystemExit(1)
