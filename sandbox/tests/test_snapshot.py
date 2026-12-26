import io
import sys
import tempfile
import unittest
from contextlib import redirect_stdout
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

    def test_edge_cases_and_cli_entrypoint(self):
        with tempfile.TemporaryDirectory() as directory, patch.object(
            snapshot, "ROOT", Path(directory).resolve()
        ):
            root = snapshot.ROOT
            project = root / "app"
            project.mkdir()
            (project / "a.txt").write_bytes(b"abc")
            (project / "b.txt").write_bytes(b"def")

            # Symlink traversal in directory()
            alias = root / "alias"
            alias.symlink_to(project)
            with self.assertRaisesRegex(ValueError, "traverse links"):
                snapshot.directory("alias/sub")

            # _copy rejects missing/non-dir source
            with self.assertRaisesRegex(ValueError, "unavailable"):
                snapshot._copy(root / "missing", root / "dest")

            # _copy propagates os.walk errors via onerror callback
            def failing_walk(_src, *, onerror=None):
                onerror(PermissionError("denied"))
                return iter(())

            with (
                patch.object(snapshot.os, "walk", side_effect=failing_walk),
                self.assertRaises(PermissionError),
            ):
                snapshot._copy(project, root / "walk_fail")

            # MAX_FILES limit
            with patch.object(snapshot, "MAX_FILES", 1), self.assertRaisesRegex(
                ValueError, "1024 entries"
            ):
                snapshot.snapshot("save", "too_many", "app")

            # File growing past MAX_SIZE while streaming
            real_open = Path.open
            growing = project / "a.txt"

            def fake_open(self_path, mode="r", *args, **kwargs):
                if self_path == growing and mode == "rb":
                    return io.BytesIO(b"x" * 20)
                return real_open(self_path, mode, *args, **kwargs)

            with (
                patch.object(snapshot, "MAX_SIZE", 10),
                patch.object(Path, "open", fake_open),
                self.assertRaisesRegex(ValueError, "exceeds 64 MiB"),
            ):
                snapshot.snapshot("save", "grew", "app")

            # Invalid snapshot name
            with self.assertRaisesRegex(ValueError, "Invalid snapshot name"):
                snapshot.snapshot("save", "bad/name", "app")

            # Symlink .snapshots storage
            import shutil

            storage = root / ".snapshots"
            shutil.rmtree(storage, ignore_errors=True)
            outside = root / "outside"
            outside.mkdir()
            storage.symlink_to(outside)
            with self.assertRaisesRegex(ValueError, "Invalid snapshot storage"):
                snapshot.snapshot("save", "s1", "app")
            storage.unlink()

            # Symlink saved snapshot directory
            storage.mkdir()
            (storage / "s_link").symlink_to(outside)
            with self.assertRaisesRegex(ValueError, "Invalid snapshot directory"):
                snapshot.snapshot("save", "s_link", "app")
            (storage / "s_link").unlink()

            # CLI main() save and restore + invalid manifest symlink
            out = io.StringIO()
            with (
                patch.object(sys, "argv", ["snapshot", "save", "cli1", str(project)]),
                redirect_stdout(out),
            ):
                snapshot.main()
            self.assertEqual(out.getvalue().strip(), "2 entries")

            manifest = storage / "cli1/manifest.json"
            manifest.unlink()
            manifest.symlink_to(project / "a.txt")
            with self.assertRaisesRegex(ValueError, "Invalid snapshot manifest"):
                snapshot.snapshot("restore", "cli1", "restored")
