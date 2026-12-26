"""Only complete, restorable workspaces may be evicted."""

import hashlib
import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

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

    def test_invalid_root_executable_walk_error_and_matches(self):
        with tempfile.TemporaryDirectory() as temp:
            base = Path(temp)
            self.assertIsNone(idle.workspace_digest(base / "missing"))
            real_ws = base / "workspace"
            (real_ws / "outputs").mkdir(parents=True)
            link_ws = base / "link_ws"
            link_ws.symlink_to(real_ws)
            self.assertIsNone(idle.workspace_digest(link_ws))

            # Executable file returns None
            exe = real_ws / "outputs/run.sh"
            exe.write_bytes(b"#!/bin/sh\n")
            exe.chmod(0o755)
            self.assertIsNone(idle.workspace_digest(real_ws))
            exe.chmod(0o644)
            expected = idle.workspace_digest(real_ws)
            self.assertIsNotNone(expected)

            # os.walk onerror propagates
            def failing_walk(_root, *, onerror=None, followlinks=False):
                onerror(PermissionError("unreadable"))
                return iter(())

            with (
                patch.object(idle.os, "walk", side_effect=failing_walk),
                self.assertRaises(PermissionError),
            ):
                idle.workspace_digest(real_ws)

            # matches() checks scratch dirs and workspace digest
            scratch_dirs = {}
            for name in ("/tmp", "/var/tmp", "/dev/shm"):
                d = base / name.strip("/").replace("/", "_")
                d.mkdir()
                scratch_dirs[name] = d
            mapping = {**scratch_dirs, "/workspace": real_ws}

            with patch.object(idle, "Path", side_effect=lambda p: mapping.get(p, Path(p))):
                self.assertTrue(idle.matches(expected))
                self.assertFalse(idle.matches("0" * 64))
                # A scratch file owned by current UID blocks eviction
                (scratch_dirs["/tmp"] / "mine").write_bytes(b"x")
                self.assertFalse(idle.matches(expected))
                # A file owned by a different UID does not block eviction
                with patch.object(idle.os, "geteuid", return_value=os.geteuid() + 1):
                    self.assertTrue(idle.matches(expected))
