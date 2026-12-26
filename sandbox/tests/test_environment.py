"""Verify the image tool inventory report without spawning external processes."""

import json
import platform
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from sandbox.runtime import environment


class EnvironmentInventoryTests(unittest.TestCase):
    def test_inventory_reports_runtime_metadata_and_packages(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            (root / "runtime").mkdir()
            (root / "node").mkdir()
            (root / "node/package.json").write_text(
                json.dumps({"dependencies": {"typescript": "7.1.2"}})
            )
            with patch.object(
                environment, "__file__", str(root / "runtime/environment.py")
            ):
                report = environment.inventory()
        self.assertEqual(report["profile"], "base")
        self.assertEqual(
            report["bash_helpers"],
            {"nexaflow-process": ["start", "status", "logs", "stop", "wait"]},
        )
        self.assertEqual(report["python"], platform.python_version())
        self.assertIsInstance(report["commands"], dict)
        self.assertIn("sh", report["commands"])
        self.assertIsInstance(report["python_packages"], dict)
        self.assertTrue(report["python_packages"])
        self.assertEqual(report["node_packages"], {"typescript": "7.1.2"})
        self.assertEqual(
            report["node_type_roots"], str(root / "node/node_modules/@types")
        )
