"""Run the unprivileged helper against a local fixture, never an external service."""

import http.client
import io
import os
import signal
import subprocess
import sys
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from unittest.mock import MagicMock, patch

from sandbox.runtime import preview


def _fake_response(status=200, body=b"<p>ok</p>", content_type="text/html"):
    response = MagicMock(status=status)
    response.read.return_value = body
    response.headers.get_content_type.return_value = content_type
    return response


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

    def test_wait_for_page_handles_ok_retries_errors_and_limits(self):
        server = MagicMock()
        server.poll.return_value = None
        with (
            patch.object(preview.http.client, "HTTPConnection") as conn_cls,
            patch.object(preview.time, "sleep"),
        ):
            conn = conn_cls.return_value
            conn.getresponse.side_effect = [
                OSError("refused"),
                http.client.RemoteDisconnected("closed"),
                _fake_response(status=503),
                _fake_response(status=200, body=b"<h1>ready</h1>"),
            ]
            kind, content = preview.wait_for_page(server, 8123, "/", 5)
            self.assertEqual((kind, content), ("text/html", b"<h1>ready</h1>"))
            self.assertEqual(conn.close.call_count, 4)

            conn.getresponse.side_effect = None
            conn.getresponse.return_value = _fake_response(
                status=200, body=b"x" * (preview.MAX_HTML + 1)
            )
            with self.assertRaisesRegex(ValueError, "exceeds 5 MiB"):
                preview.wait_for_page(server, 8123, "/", 5)

            conn.getresponse.return_value = _fake_response(status=404)
            with self.assertRaisesRegex(ValueError, "HTTP 404"):
                preview.wait_for_page(server, 8123, "/", 5)

        exited = MagicMock()
        exited.poll.return_value = 1
        with self.assertRaisesRegex(RuntimeError, "before the deadline"):
            preview.wait_for_page(exited, 8123, "/", 5)

        with (
            patch.object(preview.time, "monotonic", side_effect=[0.0, 10.0]),
            self.assertRaisesRegex(RuntimeError, "before the deadline"),
        ):
            preview.wait_for_page(server, 8123, "/", 5)

    def test_main_argument_validation(self):
        invalid_invocations = (
            ["--port", "8000"],
            ["--port", "80", "--", "python"],
            ["--port", "8000", "--wait", "0", "--", "python"],
            ["--port", "8000", "--wait", "61", "--", "python"],
            ["--port", "8000", "--path", "relative", "--", "python"],
            ["--port", "8000", "--path", "//evil.invalid", "--", "python"],
            ["--port", "8000", "--html", "out.txt", "--", "python"],
        )
        for argv in invalid_invocations:
            with (
                self.subTest(argv=argv),
                patch.object(sys, "argv", ["preview", *argv]),
                redirect_stderr(io.StringIO()),
                self.assertRaises(SystemExit) as ctx,
            ):
                preview.main()
            self.assertEqual(ctx.exception.code, 2)

    def test_main_lifecycle_html_check_and_cleanup(self):
        with tempfile.TemporaryDirectory() as root:
            out_html = Path(root, "out.html")
            server = MagicMock(pid=4242)
            with (
                patch.object(
                    sys,
                    "argv",
                    ["preview", "--port", "8123", "--html", str(out_html), "--", "srv"],
                ),
                patch.object(preview.subprocess, "Popen", return_value=server),
                patch.object(
                    preview, "wait_for_page", return_value=("text/html", b"<p>ok</p>")
                ),
                patch.object(preview.os, "killpg") as killpg,
                redirect_stdout(io.StringIO()) as stdout,
            ):
                self.assertEqual(preview.main(), 0)
            self.assertEqual(out_html.read_bytes(), b"<p>ok</p>")
            self.assertIn("http://127.0.0.1:8123/", stdout.getvalue())
            killpg.assert_called_once_with(4242, signal.SIGTERM)

            # Non-HTML or empty response fails and kills timed-out server with SIGKILL.
            for page_result in (("text/plain", b"hi"), ("text/html", b"   ")):
                with self.subTest(page_result=page_result):
                    stubborn = MagicMock(pid=5151)
                    stubborn.wait.side_effect = [
                        subprocess.TimeoutExpired("srv", 1),
                        0,
                    ]
                    with (
                        patch.object(
                            sys,
                            "argv",
                            ["preview", "--port", "8123", "--html", str(out_html), "srv"],
                        ),
                        patch.object(preview.subprocess, "Popen", return_value=stubborn),
                        patch.object(preview, "wait_for_page", return_value=page_result),
                        patch.object(preview.os, "killpg") as killpg,
                        redirect_stdout(io.StringIO()),
                        self.assertRaisesRegex(ValueError, "non-empty HTML"),
                    ):
                        preview.main()
                    self.assertEqual(
                        killpg.call_args_list[0].args, (5151, signal.SIGTERM)
                    )
                    self.assertEqual(
                        killpg.call_args_list[1].args, (5151, signal.SIGKILL)
                    )

            # --check runs bash and handles ProcessLookupError during cleanup.
            gone = MagicMock(pid=6161)
            with (
                patch.object(
                    sys,
                    "argv",
                    ["preview", "--port", "8123", "--check", "true", "--", "srv"],
                ),
                patch.object(preview.subprocess, "Popen", return_value=gone),
                patch.object(
                    preview, "wait_for_page", return_value=("text/html", b"<p>ok</p>")
                ),
                patch.object(preview.subprocess, "call", return_value=3) as call,
                patch.object(preview.os, "killpg", side_effect=ProcessLookupError),
                redirect_stdout(io.StringIO()),
            ):
                self.assertEqual(preview.main(), 3)
            self.assertEqual(call.call_args.kwargs["env"]["SERVICE_PID"], "6161")
            self.assertEqual(
                call.call_args.kwargs["env"]["PREVIEW_URL"], "http://127.0.0.1:8123/"
            )
