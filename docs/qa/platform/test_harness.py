"""Offline failure cases for the prelaunch tools. No fixture is installed."""
import io
import os
from pathlib import Path
import tarfile
import tempfile
import unittest
from unittest.mock import patch

from payload import candidate, checked_file, compare, sha, verify, LEGACY
from summary import postgres, regions, summary, tap, vitest

VERSION = "1.8.0-preview.42"
INSTALLER = "install-cloud-or-cli.sh"


class Archives(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.archive = self.root / f"BotCamp-{VERSION}-portable.tar.gz"
        self.checksums = self.root / "SHA256SUMS.txt"
        self.script = self.root / INSTALLER
        self.script.write_bytes(b"fixture")
        env = patch.dict(os.environ, {"BOTCAMP_RELEASE_VERSION": VERSION, "BOTCAMP_QA_PLATFORM": "linux",
                                      "BOTCAMP_QA_DIAGNOSTIC": "1"})
        env.start()
        self.addCleanup(env.stop)
        self.build()

    def build(self, embedded=VERSION):
        with tarfile.open(self.archive, "w:gz") as archive:
            for name, data in (("VERSION", (embedded + "\n").encode()),
                               ("scripts/" + INSTALLER, b"fixture"), ("apps/dist/x", b"test")):
                item = tarfile.TarInfo(f"BotCamp-{VERSION}-portable/" + name)
                item.size = len(data)
                archive.addfile(item, io.BytesIO(data))
        self.pin("".join(sha(f.read_bytes()) + "  " + f.name + "\n" for f in (self.archive, self.script)))

    def pin(self, text):
        self.checksums.write_text(text)
        os.environ["BOTCAMP_MANIFEST_SHA256"] = sha(self.checksums.read_bytes())

    def test_verified_fixture(self):
        self.assertEqual(verify(self.root, VERSION), self.archive)
        compare(self.archive)

    def test_wrong_platform(self):
        with patch("payload.native_platform", return_value="wsl2"):
            with self.assertRaisesRegex(ValueError, "Wrong platform"):
                candidate()

    def test_other_version_even_with_valid_pins(self):
        self.build("1.8.0-rc.1")
        with self.assertRaisesRegex(ValueError, "VERSION"):
            verify(self.root, VERSION)

    def test_unknown_version_or_path(self):
        for value in ("../1", "1.8.0-preview", "", "1.8.0-rc.2\n"):
            with self.subTest(value=value), patch.dict(os.environ, BOTCAMP_RELEASE_VERSION=value):
                with self.assertRaises(ValueError):
                    candidate()

    def test_archive_and_installer_drift(self):
        for file in (self.script, self.archive):
            with self.subTest(file=file):
                data = file.read_bytes()
                file.write_bytes(b"changed")
                with self.assertRaisesRegex(ValueError, "SHA-256 mismatch"):
                    verify(self.root, VERSION)
                file.write_bytes(data)

    def test_manifest_drift(self):
        self.checksums.write_text(self.checksums.read_text() + "\n")
        with self.assertRaisesRegex(ValueError, "SHA256SUMS"):
            verify(self.root, VERSION)

    def test_empty_incomplete_and_ambiguous_manifest(self):
        data = self.checksums.read_text()
        for text in ["", data.splitlines()[0], data.splitlines()[1], data + data]:
            self.pin(text)
            with self.assertRaises(ValueError):
                verify(self.root, VERSION)

    def test_rebuilt_payload_disagrees(self):
        for expected in ("application_sha256", "payload_sha256"):
            with self.assertRaisesRegex(ValueError, "mismatch"):
                compare(self.archive, **{expected: "0" * 64})

    def test_historical_archive_cannot_be_replaced_by_renaming(self):
        for pin in LEGACY.values():
            with self.assertRaisesRegex(ValueError, 'mismatch'):
                checked_file(self.root, self.archive.name, pin)


class Reports(unittest.TestCase):
    def test_empty_or_partial_runs(self):
        for check in (tap, vitest, regions, postgres):
            with self.subTest(check=check), self.assertRaises(ValueError):
                check("")
        for line in ("Tests 0 passed (0)", "Tests 2 skipped (2)", "Tests 1 passed (2)"):
            with self.assertRaises(ValueError):
                vitest(line)
        self.assertEqual(vitest("   Tests  7 passed | 2 skipped (9)"), (7, 2))

    def test_skipped_live_db(self):
        with self.assertRaisesRegex(ValueError, "live assertions skipped"):
            postgres("initdb (PostgreSQL) 17.12\nSkipping live DB assertions. Static gate passed.")

    def test_node_skips(self):
        log = "# tests 1\n# pass 1\n# fail 0\n# skipped 0\n# cancelled 0\n# todo 0\n"
        self.assertEqual(tap(log), 1)
        with self.assertRaises(ValueError):
            tap(log.replace("skipped 0", "skipped 1"))

    def test_partial_regional_drill(self):
        probes = "cn offline passed\ncn retry passed\nus return passed\ncn verify passed\nus verify passed\n"
        result = '{"event":"botcamp_receipts_matched","ok":true,"protocol":2,"cn_to_us":3,"us_to_cn":3}'
        regions(probes + result)
        with self.assertRaisesRegex(ValueError, "receipts"):
            regions(probes + result.replace("3", "0"))
        with self.assertRaisesRegex(ValueError, "Missing cn offline"):
            regions(result)

    def test_failed_step_with_existing_log(self):
        with tempfile.TemporaryDirectory() as tmp, patch("summary.native_platform", return_value="linux"), \
                patch.dict(os.environ, QA_CHECK="failure"):
            (Path(tmp) / "botcamp-check.log").write_text("Tests 5 passed (5)")
            with self.assertRaisesRegex(ValueError, "check failed"):
                summary("ci", Path(tmp))


if __name__ == "__main__":
    unittest.main()
