"""Opt-in PostgreSQL isolation for the loopback Playwright journeys."""

import argparse
from contextlib import contextmanager
import json
import os
from pathlib import Path
import subprocess


@contextmanager
def test_storage(root):
    parser = argparse.ArgumentParser()
    parser.add_argument("--postgres", action="store_true", help="use an isolated schema on the local PostgreSQL test cluster")
    if not parser.parse_args().postgres:
        yield {}
        return
    # Only the test-specific connection string reaches either Node process.
    key = "BOTCAMP_PG_APP_URL" if os.environ.get("BOTCAMP_PG_APP_URL") else "BOTCAMP_TEST_POSTGRES_URL"
    if not os.environ.get(key):
        parser.error("--postgres requires BOTCAMP_PG_APP_URL or BOTCAMP_TEST_POSTGRES_URL")
    url = os.environ.pop(key)
    os.environ.pop("BOTCAMP_TEST_POSTGRES_URL", None)
    guardian = Path(__file__).resolve().with_name("postgres-sandbox.mjs")
    env = {"PATH": os.environ["PATH"], "HOME": str(root), key: url}
    with subprocess.Popen(["node", str(guardian)], cwd=root, env=env,
                          stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True) as proc:
        try:
            line = proc.stdout.readline()
            if not line:
                raise RuntimeError("PostgreSQL test schema initialization failed")
            data = json.loads(line)
            yield {
                "BOTCAMP_STORAGE_DRIVER": "postgres",
                "BOTCAMP_POSTGRES_URL": url,
                "BOTCAMP_POSTGRES_SCHEMA": data["schema"],
                "BOTCAMP_PG_BLOB_DIR": data["blobDirectory"],
            }
            proc.stdin.write("verify\n")
        finally:
            proc.stdin.close()
            if proc.wait(timeout=45):
                raise RuntimeError("PostgreSQL test setup, verification or cleanup failed")
