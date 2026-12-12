"""Only complete, restorable workspaces may be evicted."""

import hashlib
import json
import tempfile
import unittest
from pathlib import Path

from ..runtime import idle


class IdleWorkspaceTests(unittest.TestCase):
    def test_digest_includes_nested_outputs_and_empty_files(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            files = {"project/a/说明.txt": b"", "outputs/report.csv": b"data"}
            hashes = {}
            for path, content in files.items():
                (root / path).parent.mkdir(parents=True)
                (root / path).write_bytes(content)
                hashes[path] = hashlib.sha256(content).hexdigest()
            expected = hashlib.sha256(json.dumps(hashes, sort_keys=True).encode()).hexdigest()
            self.assertEqual(idle.workspace_digest(root), expected)
            (root / "outputs/report.csv").write_bytes(b"edited")
            self.assertNotEqual(idle.workspace_digest(root), expected)
            (root / "outputs/report.csv").unlink()
            self.assertNotEqual(idle.workspace_digest(root), expected)

    def test_extra_state_keeps_guest(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            (root / "outputs").mkdir()
            self.assertIsNotNone(idle.workspace_digest(root))
            for path in ("scratch", "outputs/empty"):
                (root / path).mkdir()
                self.assertIsNone(idle.workspace_digest(root))
                (root / path).rmdir()
            (root / "outputs/link").symlink_to(root)
            self.assertIsNone(idle.workspace_digest(root))
            (root / "outputs/link").unlink()
            (root / "notes.txt").write_text("draft")
            self.assertIsNone(idle.workspace_digest(root))
