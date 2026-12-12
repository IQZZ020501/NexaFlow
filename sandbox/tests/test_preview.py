"""Run the unprivileged helper against a local fixture, never an external service."""

import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from sandbox.runtime import preview


class ServicePreviewTests(unittest.TestCase):
    def test_service_lifetime(self):
        with tempfile.TemporaryDirectory() as root:
            index = Path(root, "index.html")
            index.write_text("<p>hello</p>")
            result = subprocess.run(
                [sys.executable, preview.__file__, "--port", "9737", "--html", "page.html",
                 "--check", 'echo "$SERVICE_PID" > pid; test "$PREVIEW_URL" = http://127.0.0.1:9737/ && exit 7',
                 "--", sys.executable, "-m", "http.server", "9737", "--bind", "127.0.0.1"],
                cwd=root, capture_output=True, timeout=10,
            )
            self.assertEqual(result.returncode, 7, result.stderr)
            self.assertEqual(Path(root, "page.html").read_bytes(), index.read_bytes())
            with self.assertRaises(ProcessLookupError):
                os.kill(int(Path(root, "pid").read_text()), 0)
