import os
import runpy
import unittest
from pathlib import Path
from unittest import mock

helper = runpy.run_path(str(Path(__file__).resolve().parents[4] / "scripts/batch-cpu.py"))


class BatchCPU(unittest.TestCase):
    def test_quota_and_allowed(self):
        for limit in ["400000 100000", "max 100000"]:
            self.assertEqual(helper["choose"]({8, 2, 4, 10}, limit), [2, 4])
        for limit in ["350000 100000", "max 0", "none", "400 x"]:
            with self.assertRaises(ValueError):
                helper["choose"](set(range(8)), limit)
        with self.assertRaises(ValueError):
            helper["choose"](set(range(2)), "max 100000")

    def test_never_executes_outside_restricted_child(self):
        with mock.patch.object(os, "sched_getaffinity", create=True) as get, \
                mock.patch.object(os, "sched_setaffinity", create=True) as restrict, \
                mock.patch.object(Path, "read_text", return_value="max 100000"), \
                mock.patch.object(os, "execvp") as execute:
            get.return_value = {2, 4, 8, 10}
            with self.assertRaises(ValueError):
                helper["main"](["--", "job"])
            execute.assert_not_called()
            restrict.assert_called_once_with(0, [2, 4])
            get.side_effect = [{2, 4, 8, 10}, {2, 4}]
            helper["main"](["--", "job", "a b"])
            execute.assert_called_once_with("job", ["job", "a b"])


if __name__ == "__main__":
    unittest.main()
