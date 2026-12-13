#!/usr/bin/env python3
"""Export receipt counts and digests locally. Compare only the two summaries offline."""
import hashlib
import json
import os
from pathlib import Path
import re
import sqlite3
import sys
from urllib.parse import urlsplit


HEX = re.compile(r"[0-9a-f]{64}")
PEER = {"cn": "us", "us": "cn"}
MAX_SEQ = 2**53 - 1


class Invalid(Exception):
    pass


def check(ok, code):
    if not ok:
        raise Invalid(code)


def read_json(path):
    check(path.is_file() and not path.is_symlink() and path.stat().st_size <= 4096, "INVALID_FILE")
    return json.loads(path.read_bytes())


def fingerprint(value):
    return hashlib.sha256(json.dumps(value, separators=(",", ":")).encode()).hexdigest()


def origin(url):
    parsed = urlsplit(url)
    check(parsed.scheme == "https" and parsed.hostname and parsed.username is None
          and parsed.password is None and parsed.path in ("", "/")
          and not parsed.query and not parsed.fragment, "INVALID_ORIGIN")
    return "https://" + parsed.hostname + (f":{parsed.port}" if parsed.port not in (443, None) else "")


def direction(db, outgoing, protocol):
    table = "region_outbox" if outgoing else "region_inbox"
    columns = {row[1] for row in db.execute(f"PRAGMA table_info({table})")}
    check("lane" in columns or protocol == 1, "MISSING_LANE")
    lane_expr = "lane" if "lane" in columns else "''"
    done_expr = "done" if outgoing else "1"
    digest = hashlib.sha256()
    count = pending = last = 0
    parallel = False
    # The same ordered representation covers old v1 databases and the empty-lane v1 prefix in v2.
    rows = db.execute(f"SELECT seq,id,state,{lane_expr},{done_expr} FROM {table} ORDER BY seq")
    for seq, event, state, lane, done in rows:
        check(type(seq) is int and last < seq <= MAX_SEQ and isinstance(event, str)
              and len(event) == 36 and done in (0, 1), "INVALID_RECEIPT")
        check(state in (("delivered", "rejected") if done else ("pending", "rejected")), "INVALID_STATE")
        if lane != "":
            check(protocol == 2 and isinstance(lane, str) and HEX.fullmatch(lane), "INVALID_LANE")
            parallel = True
        check(not parallel or lane != "", "INVALID_CUTOVER")
        digest.update((json.dumps([seq, event, state, lane], separators=(",", ":")) + "\n").encode())
        count += 1
        pending += 1 - done  # Includes cancellation requests without a final receipt.
        last = seq
    if outgoing:
        # sqlite_sequence survives a deleted tail, even if both backups lack the same last row.
        row = db.execute("SELECT seq FROM sqlite_sequence WHERE name='region_outbox'").fetchone()
        high_water = row[0] if row else 0
        check(type(high_water) is int and last <= high_water <= MAX_SEQ, "INVALID_SEQUENCE")
        last = high_water
    return dict(count=count, pending=pending, gaps=last - count, sha256=digest.hexdigest())


def summarize(bundle):
    db_file = bundle / "botcamp.sqlite"
    meta = read_json(bundle / "backup-manifest.json")
    check(db_file.is_file() and not db_file.is_symlink() and not bundle.is_symlink()
          and not any(bundle.glob("botcamp.sqlite-*")), "NOT_OFFLINE_SNAPSHOT")
    digest = hashlib.sha256()
    with db_file.open("rb") as stream:
        while chunk := stream.read(1024 * 1024):
            digest.update(chunk)
    check(meta.get("complete") is True and meta.get("db_filename") == db_file.name
          and meta.get("db_bytes") == db_file.stat().st_size and meta.get("db_sha256") == digest.hexdigest(),
          "SNAPSHOT_MISMATCH")
    db = sqlite3.connect(db_file.resolve().as_uri() + "?mode=ro&immutable=1", uri=True)
    try:
        db.execute("PRAGMA query_only=ON")
        db.execute("PRAGMA trusted_schema=OFF")
        site, bound = db.execute("SELECT region,peer_origin FROM region_home WHERE singleton=1").fetchone()
        check(site in PEER and os.getenv("BOTCAMP_REGION") == site, "WRONG_SITE")
        protocol = 2 if bound.startswith("v2:") else 1
        peer = origin(os.getenv("BOTCAMP_PEER_URL", ""))
        own = origin("https://" + os.getenv("BOTCAMP_DOMAIN", ""))
        check(peer != own and bound == ("v2:" if protocol == 2 else "") + peer, "WRONG_PEER")
        pair = [own, peer] if site == "cn" else [peer, own]
        return dict(ok=True, schema=1, site=site, protocol=protocol, pair_sha256=fingerprint(pair),
                    outbound=direction(db, True, protocol), inbound=direction(db, False, protocol))
    finally:
        db.close()


def load_site(path, site):
    return validate_site(read_json(path), site)


def validate_site(data, site):
    check(isinstance(data, dict) and set(data) == {
        "ok", "schema", "site", "protocol", "pair_sha256", "outbound", "inbound"
    } and data["ok"] is True and type(data["schema"]) is int and data["schema"] == 1
          and data["site"] == site and type(data["protocol"]) is int and data["protocol"] in (1, 2)
          and isinstance(data["pair_sha256"], str) and HEX.fullmatch(data["pair_sha256"]), "INVALID_SUMMARY")
    for key in ("outbound", "inbound"):
        value = data[key]
        check(isinstance(value, dict) and set(value) == {"count", "pending", "gaps", "sha256"}
              and isinstance(value["sha256"], str) and HEX.fullmatch(value["sha256"])
              and all(type(value[k]) is int and 0 <= value[k] <= MAX_SEQ for k in ("count", "pending", "gaps")),
              "INVALID_SUMMARY")
        check(value["pending"] == 0, "QUEUE_NOT_DRAINED")
        check(value["gaps"] == 0, "RECEIPT_GAP")
    return data


def pair(cn_path, us_path):
    cn, us = load_site(cn_path, "cn"), load_site(us_path, "us")
    check(cn["pair_sha256"] == us["pair_sha256"], "PAIR_MISMATCH")
    check(cn["protocol"] == us["protocol"], "PROTOCOL_MISMATCH")
    check(cn["outbound"] == us["inbound"], "CN_TO_US_MISMATCH")
    check(us["outbound"] == cn["inbound"], "US_TO_CN_MISMATCH")
    return cn


def main(args):
    if len(args) == 2 and args[0] == "export":
        return summarize(Path(args[1]))
    check(len(args) in (3, 5) and args[0] == "verify", "INVALID_ARGUMENTS")
    current = pair(Path(args[1]), Path(args[2]))
    if len(args) == 5:
        before = pair(Path(args[3]), Path(args[4]))
        check(all(current[k] == before[k] for k in ("pair_sha256", "outbound", "inbound")), "CHECKPOINT_MISMATCH")
    return dict(ok=True, event="botcamp_receipts_matched", protocol=current["protocol"],
                baseline_checked=len(args) == 5,
                cn_to_us=current["outbound"]["count"], us_to_cn=current["inbound"]["count"])


if __name__ == "__main__":
    try:
        print(json.dumps(main(sys.argv[1:])))
    except Exception as error:
        # Never copy a row, identifier, path, hostname or user-supplied value to a diagnostic.
        print(json.dumps(dict(ok=False, code=str(error) if isinstance(error, Invalid) else "INVALID_INPUT")))
        sys.exit(1)
