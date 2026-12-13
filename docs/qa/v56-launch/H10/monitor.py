"""Exercise the AWS host's metrics and backup branches without AWS or Docker."""
import json
import os
from pathlib import Path
import re
from shutil import which
import subprocess
from tempfile import TemporaryDirectory
import time
import unittest

AWS = Path(__file__).resolve().parents[4] / "deploy/aws"
REGIONS = {"cn": "cn-northwest-1", "us": "us-east-1"}

# No real client is invoked. The node -e sample comes from operate.sh itself.
DOCKER = """#!/bin/bash
set -eu
[[ "$*" == "compose -p botcamp-$BOTCAMP_REGION "* ]]
if [[ "$*" == *"exec -T api node -e "* ]]; then
  exec "$NODE" --require ./responses.cjs -e "${!#}"
fi
[[ "$*" == *"region-probe"* && "$FAULT" != offline ]] || exit 1
echo "$PROBE"
"""
RESPONSES = """
globalThis.fetch = async url => {
  const path = new URL(url).pathname;
  const ready = process.env.FAULT !== "down";
  if (path === "/readyz") return Response.json({ready,db_ok:ready}, {status:ready ? 200 : 503});
  if (path !== "/metrics") throw Error("unexpected endpoint");
  return new Response(process.env.FAULT === "missing" ? "# no gauge" :
    "botcamp_region_oldest_pending_seconds " + process.env.AGE + "\\n");
};
"""


class Monitor(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.marker = self.root / "data/last-upload"
        self.marker.parent.mkdir()
        (self.root / "checkpoints").mkdir()
        (self.root / "deploy/aws").mkdir(parents=True)
        (self.root / "deploy/aws/checkpoint.py").symlink_to(AWS / "checkpoint.py")
        (self.root / "responses.cjs").write_text(RESPONSES)
        (self.root / "deploy/aws/backup.sh").write_text("""
case "$1" in
  capacity) echo "{\\"capacity_ok\\":$FIT}" ;;
  upload) [[ "$FAULT" != denied ]] ;;
  *) exit 1 ;;
esac
""")
        for name, script in {
            "docker": DOCKER,
            "aws": """#!/bin/bash
set -eu
[[ "$1 $2" == "cloudwatch put-metric-data" && "$FAULT" != reject ]] || exit 1
printf '%s\\n' "$@" > published
""",
            "df": """#!/bin/bash
echo 'Filesystem 1024-blocks Used Available Capacity Mounted on'
echo "vol 100 $DISK 0 $DISK% /data"
echo "root 100 $SYSTEM 0 $SYSTEM% /"
""",
        }.items():
            (self.root / name).write_text(script)
            (self.root / name).chmod(0o700)
        # Run the complete case statement, skipping the host-only mount and
        # serial-number checks. Move the marker to the disposable directory.
        source = (AWS / "operate.sh").read_text()
        self.script = "set -euo pipefail\n" + source[source.index("stack=(docker"):].replace("/srv/botcamp", "data")

    def invoke(self, operation="metrics", site="cn", fail=False, **values):
        published = self.root / "published"
        published.unlink(missing_ok=True)
        env = dict(PATH=f"{self.root}:/usr/bin:/bin", NODE=which("node"), HOME=str(self.root),
                   AWS_REGION=REGIONS[site], BOTCAMP_REGION=site, BOTCAMP_BACKUP_BUCKET="isolated-" + site,
                   BOTCAMP_BACKUP_BUCKET_OWNER="123456789012", BOTCAMP_PAIRED_CHECKPOINTS="0",
                   BOTCAMP_REGION_BACKUP_ROOT=str(self.root / "staging"),
                   PROBE=json.dumps(dict(ok=True, event="botcamp_peer_verified", elapsed_ms=37,
                                         region=site, peer="us" if site == "cn" else "cn", checkpoint=None)),
                   FAULT="", AGE="0", FIT="1", DISK="41", SYSTEM="45")
        env.update(values)
        result = subprocess.run(["bash", "-c", self.script, "operate.sh", operation],
                                env=env, cwd=self.root, capture_output=True, text=True, timeout=10)
        self.assertEqual(result.returncode == 0, not fail, result.stderr)
        if fail or operation != "metrics":
            self.assertFalse(published.exists())
            return
        fields = published.read_text().splitlines()
        self.assertEqual(fields[:7], ["cloudwatch", "put-metric-data", "--region", REGIONS[site],
                                      "--namespace", "BotCamp/" + site, "--metric-data"])
        metrics = {}
        for field in fields[7:]:
            match = re.fullmatch(r"MetricName=(\w+),Value=(-?\d+(?:\.\d+)?)", field)
            self.assertIsNotNone(match)
            self.assertNotIn(match[1], metrics)
            metrics[match[1]] = float(match[2])
        return metrics

    def stamp(self, age):
        self.marker.touch()
        t = time.time() - age
        os.utime(self.marker, (t, t))

    def test_normal_and_offline_recovery(self):
        for site in REGIONS:
            with self.subTest(site=site):
                lost = self.invoke(site=site, FAULT="offline", FIT="0", DISK="81", AGE="120.25")
                self.assertEqual(lost, dict(Ready=1, PeerReachable=0, BackupFits=0, DiskUsedPercent=81,
                                            PendingSeconds=120.25, BackupAgeHours=999))
                self.invoke("backup", site=site)
                self.assertEqual(self.invoke(site=site), dict(Ready=1, PeerReachable=1, PeerLatencyMs=37,
                                 BackupFits=1, DiskUsedPercent=45, PendingSeconds=0, BackupAgeHours=0))
                self.marker.unlink()

    def test_failed_probe_does_not_clear_backlog(self):
        self.assertGreater(self.invoke(AGE="130")["PendingSeconds"], 120)
        for fault in ("down", "missing"):
            with self.subTest(fault=fault):
                sample = self.invoke(FAULT=fault)
                self.assertEqual(sample["Ready"], 0)
                self.assertNotIn("PendingSeconds", sample)
        self.assertEqual(self.invoke()["PendingSeconds"], 0)

    def test_future_upload_does_not_look_fresh(self):
        self.stamp(-7200)
        self.assertEqual(self.invoke()["BackupAgeHours"], 999)

    def test_denied_upload_does_not_refresh_and_rejected_metrics_fail(self):
        self.stamp(27 * 3600)
        before = self.marker.stat().st_mtime_ns
        self.invoke("backup", FAULT="denied", fail=True)
        self.assertEqual(self.marker.stat().st_mtime_ns, before)
        self.assertEqual(self.invoke()["BackupAgeHours"], 27)
        self.invoke(FAULT="reject", fail=True)
        self.stamp(26 * 3600 + 3500)
        self.assertEqual(self.invoke()["BackupAgeHours"], 26)

    def test_pair_age_requires_verified_marker_and_opt_in(self):
        def read_age():
            return self.invoke(BOTCAMP_PAIRED_CHECKPOINTS="1")["PairedAgeHours"]
        self.assertEqual(read_age(), 999)
        marker = self.root / "checkpoints/verified.json"
        marker.write_text("{}")
        self.assertEqual(read_age(), 999)
        for hours in (27, 0):
            marker.write_text(json.dumps(dict(site="cn", at=int(time.time())-hours*3600,
                proof="a"*64, pair_id="b"*64, key="backups/cn/20260101T000000Z-" + "c"*64 + ".tar")))
            self.assertEqual(read_age(), hours)
        self.assertNotIn("PairedAgeHours", self.invoke())

    def test_alarm_definitions(self):
        source = (AWS / "terraform/alarms.tf").read_text()
        rules = re.findall(r'(\w+)\s+= \{ threshold = (\d+), op = "(\w+)", stat = "(\w+)", period = (\d+), count = (\d+) \}', source)
        low = ("1", "LessThanThreshold", "Minimum")
        high = ("GreaterThanThreshold", "Maximum")
        self.assertEqual({name: tuple(rule) for name, *rule in rules}, {
            "Ready": (*low, "60", "3"), "PeerReachable": (*low, "60", "3"),
            "BackupFits": (*low, "300", "2"), "PendingSeconds": ("120", *high, "60", "2"),
            "DiskUsedPercent": ("80", *high, "60", "2"), "BackupAgeHours": ("26", *high, "300", "1"),
            "PairedAgeHours": ("26", *high, "300", "1")})
        self.assertRegex(source, r'var.paired_checkpoints \? \{\s+PairedAgeHours')
        for field, key in (("period", "period"), ("evaluation_periods", "count"), ("statistic", "stat"),
                           ("threshold", "threshold"), ("comparison_operator", "op")):
            self.assertRegex(source, field + r"\s+= each\.value\." + key + r"\b")
        self.assertRegex(source, r'treat_missing_data\s+= "breaching"')
        for action in ("alarm_actions", "ok_actions"):
            self.assertRegex(source, action + r"\s+= \[aws_sns_topic.ops.arn\]")


if __name__ == "__main__":
    unittest.main(verbosity=2)
