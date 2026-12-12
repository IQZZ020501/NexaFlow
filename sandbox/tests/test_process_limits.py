import resource
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from sandbox.runtime import process_limits


class ProcessBudgetTests(unittest.TestCase):
    def test_guest_limit_accounts_for_supervisor_and_fails_closed(self):
        with tempfile.TemporaryDirectory() as root, patch.object(
            process_limits, "CGROUP", Path(root)
        ), patch.object(resource, "setrlimit") as limit:
            (Path(root) / "pids.max").write_text("96")
            current = Path(root) / "pids.current"
            current.write_text("5")
            tasks = process_limits.ProcessBudget(64)
            tasks.apply_in_child()
            limit.assert_not_called()
            current.write_text("69")
            self.assertFalse(tasks.exceeded())
            current.write_text("70")
            self.assertTrue(tasks.exceeded())
            current.unlink()
            self.assertTrue(tasks.exceeded())

    def test_unbounded_or_missing_controller_keeps_uid_limit(self):
        with tempfile.TemporaryDirectory() as root, patch.object(
            process_limits, "CGROUP", Path(root)
        ), patch.object(resource, "setrlimit") as limit:
            (Path(root) / "pids.current").write_text("1")
            for cap in (None, "max", "1024", "0"):
                if cap is not None:
                    (Path(root) / "pids.max").write_text(cap)
                tasks = process_limits.ProcessBudget(32)
                tasks.apply_in_child()
                limit.assert_called_once_with(resource.RLIMIT_NPROC, (32, 32))
                limit.reset_mock()
                self.assertFalse(tasks.exceeded())
