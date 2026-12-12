import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from sandbox.runtime import snapshot


class SnapshotTests(unittest.TestCase):
    def test_round_trip_and_failure_boundaries(self):
        with tempfile.TemporaryDirectory() as directory, patch.object(
            snapshot, "ROOT", Path(directory).resolve()
        ):
            original = snapshot.ROOT / "project"
            (original / "empty").mkdir(parents=True)
            script = original / "test.sh"
            script.write_bytes(b"echo hello")
            script.chmod(0o700)
            self.assertEqual(snapshot.snapshot("save", "v1", "project"), 2)
            script.write_text("changed")
            snapshot.snapshot("restore", "v1", "copy")
            self.assertEqual((snapshot.ROOT / "copy/test.sh").read_bytes(), b"echo hello")
            self.assertTrue((snapshot.ROOT / "copy/empty").is_dir())
            with self.assertRaises(ValueError):
                snapshot.snapshot("restore", "v1", "project")
            (snapshot.ROOT / ".snapshots/v1/files/test.sh").write_text("changed")
            with self.assertRaises(ValueError):
                snapshot.snapshot("restore", "v1", "invalid")
            self.assertFalse((snapshot.ROOT / "invalid").exists())
            for path in ("../other", ".", ".snapshots", "/tmp"):
                with self.assertRaises(ValueError):
                    snapshot.snapshot("save", "outside", path)
            with patch.object(snapshot, "MAX_SIZE", 3), self.assertRaises(ValueError):
                snapshot.snapshot("save", "large", "project")
            (original / "link").symlink_to(script)
            with self.assertRaises(ValueError):
                snapshot.snapshot("save", "links", "project")
