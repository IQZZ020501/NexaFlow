"""Offline release gates. Only synthetic payloads and loopback HTTP are used."""

import json
import subprocess
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch

from scripts import (
    qa_health,
    qa_install,
    qa_load,
    qa_model,
    qa_report,
    qa_soak,
    qa_staging,
    release_gate,
)
from scripts.release import REGISTRY, REPOSITORIES, ROOT, render_compose


class ReleaseGateTests(unittest.TestCase):
    def setUp(self):
        self.version = "v1.0.0-rc.2"
        self.sha = "a" * 40
        self.digests = {name: "sha256:" + digit * 64 for name, digit in zip(REPOSITORIES, "abc")}
        self.record = release_gate.manifest(self.version, self.sha, self.digests, "12")

    def test_only_a_matching_numbered_rc_can_be_promoted(self):
        release_gate.validate_request(self.version)
        release_gate.validate_request("v1.0.0", self.version, "43")
        for version, candidate, run in (
            ("v1.0.0", "", ""),
            ("v1.0.0", self.version, ""),
            ("v1.0.0", "v1.0.0-beta.3", "12"),
            ("v1.0.1", self.version, "12"),
            ("v1.0.0", self.version, "-1"),
            (self.version, self.version, "12"),
            ("v1.0.0-test", "", ""),
            ("v1.0.0-rc.01", "", ""),
        ):
            with self.subTest(version=version, candidate=candidate), self.assertRaises(ValueError):
                release_gate.validate_request(version, candidate, run)

    def test_changed_tags_or_unavailable_registry_block_writes(self):
        for result, error in ((0, ValueError), (1, RuntimeError)):
            with (
                patch(
                    "scripts.release_gate.subprocess.run",
                    return_value=subprocess.CompletedProcess([], result, "", "connection refused"),
                ) as run,
                self.assertRaises(error),
            ):
                release_gate.promote("v1.0.0", self.digests)
            self.assertEqual(run.call_count, 1)
            self.assertIn("inspect", run.call_args.args[0])

    def test_no_build_during_promotion_and_all_references_are_by_digest(self):
        with (
            patch("scripts.release_gate.require_unused_tags") as unused,
            patch("scripts.release_gate.verify_images") as verify,
            patch("scripts.release_gate.subprocess.run") as run,
        ):
            release_gate.promote("v1.0.0", self.digests)
            unused.assert_called_once_with("v1.0.0")
            verify.assert_called_once_with("v1.0.0", self.digests)
            self.assertEqual(run.call_count, 3)
            for call, (component, repository) in zip(run.call_args_list, REPOSITORIES.items()):
                image = f"{REGISTRY}/{repository}"
                self.assertEqual(
                    call.args[0],
                    [
                        "docker",
                        "buildx",
                        "imagetools",
                        "create",
                        "--tag",
                        image + ":v1.0.0",
                        image + "@" + self.digests[component],
                    ],
                )

    def test_reject_modified_assets_wrong_source_and_wrong_workflow(self):
        with self.assertRaises(ValueError):
            release_gate.verify_candidate(self.version, {**self.record, "compose_sha256": "stale"})
        with (
            patch("scripts.release_gate.subprocess.check_output", return_value="b" * 40),
            self.assertRaises(ValueError),
        ):
            release_gate.verify_candidate(self.version, self.record)
        proof = release_gate.evidence(self.record, "43")
        with self.assertRaises(ValueError):
            release_gate.verify_qualification(self.record, proof, "44", self.sha)
        with self.assertRaises(ValueError):
            release_gate.verify_qualification(
                {**self.record, "source": "b" * 40}, proof, "43", self.sha
            )
        run = {
            "path": ".github/workflows/quality.yml",
            "head_sha": self.sha,
            "head_branch": "main",
            "event": "workflow_dispatch",
            "conclusion": "success",
        }
        for change in (
            {"event": "schedule"},
            {"conclusion": "failure"},
            {"head_sha": "b" * 40},
            {"head_branch": "feature"},
            {"path": ".github/workflows/ci.yml"},
            {},
        ):
            with patch(
                "scripts.release_gate.subprocess.run",
                return_value=subprocess.CompletedProcess(
                    [],
                    0,
                    json.dumps({**run, **change}),
                ),
            ):
                if change:
                    with self.assertRaises(ValueError):
                        release_gate.verify_qualification(self.record, proof, "43", self.sha)
                else:
                    release_gate.verify_qualification(self.record, proof, "43", self.sha)

    def test_build_evidence_is_immutable_even_if_release_assets_change(self):
        def fake_command(command, **_kwargs):
            if command[:3] == ["gh", "run", "download"]:
                target = Path(command[-1]) / "release.json"
                target.write_text(json.dumps({**self.record, "version": "v1.0.0-rc.3"}))

        with (
            patch("scripts.release_gate.subprocess.check_output", return_value=self.sha),
            patch("scripts.release_gate.subprocess.run", side_effect=fake_command),
            patch("scripts.release_gate.require_run"),
            patch("scripts.release_gate.verify_images") as registry,
            self.assertRaisesRegex(ValueError, "original build"),
        ):
            release_gate.verify_candidate(self.version, self.record)
        registry.assert_not_called()

    def measurements(self):
        return {
            "live": {
                "passed": True,
                "pass_rate": 1,
                "file_pass_rate": 1,
                "samples": 6,
                "executed_turns": 10,
                "tokens": 7000,
            },
            "health": {"checks": 1441, "failures": 0, "elapsed_seconds": 86400, "availability": 1},
            "visual": {key: {"passed": True} for key in ("docx", "xlsx", "pdf", "pptx")},
            "load": [{"requests": n, "succeeded": n - 2, "p95_seconds": 2} for n in (8, 32, 100)],
            "bursts": [{"requests": 8, "succeeded": 6, "p95_seconds": 2}] * 24,
        }

    def test_qualification_requires_observed_measurements_not_just_job_status(self):
        measurements = self.measurements()
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            for name, value in measurements.items():
                (root / f"{name}.json").write_text(json.dumps(value))
            release_gate.require_metrics(root)
            for name, value in (
                ("live", {**measurements["live"], "executed_turns": 9}),
                ("live", {**measurements["live"], "file_pass_rate": 0.75}),
                ("live", {**measurements["live"], "tokens": float("nan")}),
                ("health", {**measurements["health"], "elapsed_seconds": 86399}),
                ("health", {**measurements["health"], "failures": 2}),
                ("health", {**measurements["health"], "availability": 0.9997}),
                ("visual", {**measurements["visual"], "pptx": {"passed": False}}),
                ("load", measurements["load"][:-1]),
                ("bursts", measurements["bursts"][:-1]),
            ):
                path = root / f"{name}.json"
                path.write_text(json.dumps(value))
                with self.subTest(name=name), self.assertRaises(ValueError):
                    release_gate.require_metrics(root)
                path.write_text(json.dumps(measurements[name]))

    def test_release_record_qualification_and_promotion_share_the_same_images(self):
        def action(name, **env):
            with patch.dict("os.environ", env), patch("sys.argv", ["release_gate", name]):
                release_gate.main()

        def external(command, **_kwargs):
            if command[:3] == ["gh", "run", "download"]:
                (Path(command[-1]) / "release.json").write_text(json.dumps(self.record))
            elif command[:2] == ["gh", "api"]:
                run_id = command[-1].split("/")[-1]
                workflow = {"12": "release", "43": "quality"}[run_id]
                return subprocess.CompletedProcess(
                    command,
                    0,
                    json.dumps(
                        {
                            "path": f".github/workflows/{workflow}.yml",
                            "head_branch": "main",
                            "head_sha": self.sha,
                            "event": "workflow_dispatch",
                            "conclusion": "success",
                        }
                    ),
                )
            else:
                self.assertIn(command[:2], [["git", "merge-base"], ["git", "diff"]])

        with (
            tempfile.TemporaryDirectory() as directory,
            patch.dict(
                "os.environ",
                {
                    "RUNNER_TEMP": directory,
                    "GITHUB_SHA": self.sha,
                    "GITHUB_OUTPUT": str(Path(directory) / "output"),
                },
                clear=True,
            ),
            patch("scripts.release_gate.subprocess.check_output", return_value=self.sha),
            patch("scripts.release_gate.subprocess.run", side_effect=external),
            patch("scripts.release_gate.verify_images") as verify,
            patch("scripts.release_gate.promote") as publish,
        ):
            root = Path(directory)
            asset = root / "nexaflow-release"
            asset.mkdir()
            (asset / "docker-compose.yml").write_text(
                render_compose(
                    (ROOT / "docker-compose.yml").read_text(), self.version, self.digests
                )
            )
            action(
                "record",
                RELEASE_VERSION=self.version,
                GITHUB_RUN_ID="12",
                SOURCE_SHA=self.sha,
                **{f"{name.upper()}_DIGEST": value for name, value in self.digests.items()},
            )
            self.assertEqual(json.loads((asset / "release.json").read_text()), self.record)
            asset.rename(root / "candidate")
            action("candidate", CANDIDATE=self.version)
            verify.assert_called_once_with(self.version, self.digests)
            (root / "metrics").mkdir()
            for name, value in self.measurements().items():
                (root / "metrics" / f"{name}.json").write_text(json.dumps(value))
            action("qualify", GITHUB_RUN_ID="43")
            with self.assertRaises(ValueError):
                action(
                    "promote", RELEASE_VERSION="v1.0.0", CANDIDATE=self.version, QUALITY_RUN="44"
                )
            publish.assert_not_called()
            action("promote", RELEASE_VERSION="v1.0.0", CANDIDATE=self.version, QUALITY_RUN="43")
            publish.assert_called_once_with("v1.0.0", self.digests)
            output = dict(line.split("=", 1) for line in (root / "output").read_text().splitlines())
            self.assertEqual(output, {"source": self.sha, **self.digests})

    def test_ephemeral_fixture_uses_the_rendered_template_on_loopback(self):
        content = render_compose(
            (ROOT / "docker-compose.yml").read_text(), self.version, self.digests
        )
        first = qa_install.fixture(content)
        self.assertNotEqual(first, qa_install.fixture(content))
        self.assertNotIn("CHANGE_ME_Admin_123!", first)
        self.assertNotIn("CHANGE_ME_Postgres_123!", first)
        self.assertIn('"127.0.0.1:8080:3000"', first)
        self.assertNotIn('&sandbox-api-key ""', first)
        with self.assertRaises(ValueError):
            qa_install.fixture(first)
        for runner, system in (("self-hosted", "Linux"), ("github-hosted", "macOS"), ("", "Linux")):
            with (
                patch.dict(
                    "os.environ",
                    {
                        "QA_RUNNER_ENVIRONMENT": runner,
                        "RUNNER_OS": system,
                        "RUNNER_ENVIRONMENT": "github-hosted",
                    },
                ),
                self.assertRaises(RuntimeError),
            ):
                qa_install.install(Path("unused"))

    def test_staging_requires_the_exact_ghcr_tag_and_digest_repository(self):
        def inspect(*args):
            if args[0] == "ps":
                return args[-1].split("=")[-1].encode()
            service = args[-1]
            component = {"db": "postgres", "execution-image": "sandbox"}.get(service, "app")
            name = REPOSITORIES[component]
            if args[0] == "image":
                return json.dumps([f"{digest_repo}/{name}@{self.digests[component]}"]).encode()
            state = "exited" if service == "execution-image" else "running"
            return f"{tag_repo}/{name}:{self.version} {service} {state} 0 timestamp none".encode()

        with patch("scripts.qa_staging.docker", side_effect=inspect):
            tag_repo = digest_repo = REGISTRY
            self.assertEqual(len(qa_staging.verify_staging("qa", self.record)), 9)
            for wrong in (f"docker.io/{REGISTRY}", REGISTRY.removeprefix("ghcr.io/"), REGISTRY + "-other"):
                for tag_repo, digest_repo in ((wrong, REGISTRY), (REGISTRY, wrong)):
                    with self.subTest(tag=tag_repo, digest=digest_repo), self.assertRaises(RuntimeError):
                        qa_staging.verify_staging("qa", self.record)

    def test_staging_rejects_an_image_with_the_right_tag_but_wrong_digest(self):
        tag = f"{REGISTRY}/nexaflow-app:{self.version}"
        with (
            patch(
                "scripts.qa_staging.docker",
                side_effect=[b"container", f"{tag} id running 0 timestamp healthy".encode(), b"[]"],
            ),
            self.assertRaisesRegex(RuntimeError, "digest"),
        ):
            qa_staging.verify_staging("qa", self.record)

    def test_execution_smoke_only_uses_the_test_bridge_and_private_environment(self):
        config = {
            "opensandbox": {"environment": {"OPENSANDBOX_SERVER_API_KEY": "test-key"}},
            "execution-image": {"image": "test-image"},
        }
        with (
            patch(
                "scripts.qa_install.docker",
                side_effect=[
                    b'{"qa":{"IPAddress":"192.168.10.2"}}',
                    b'{"qa":{"IPAddress":"127.0.0.1"}}',
                ],
            ),
            patch("scripts.qa_install.subprocess.run") as smoke,
        ):
            qa_install.check_execution("id", config)
            with self.assertRaises(ValueError):
                qa_install.check_execution("id", config)
            smoke.assert_called_once()
            self.assertIn("http://192.168.10.2:8088", smoke.call_args.args[0])
            self.assertNotIn("test-key", str(smoke.call_args.args[0]))
            self.assertEqual(smoke.call_args.kwargs["env"]["OPENSANDBOX_API_KEY"], "test-key")


class OperationsTests(unittest.TestCase):
    def test_model_session_logs_out_on_failure_and_bounds_cost(self):
        settings = {
            "QA_SITE_URL": "https://qa.example.org",
            "QA_USERNAME": "test-user",
            "QA_PASSWORD": "test-password",
            "QA_MAX_REPORTED_TOKENS": "15000",
            "RUNNER_TEMP": "/unused",
        }
        with (
            patch.dict("os.environ", settings, clear=True),
            patch("scripts.qa_model.api") as api,
            patch("scripts.qa_model.subprocess.run", side_effect=TimeoutError) as run,
        ):
            api.return_value.return_value = {
                "must_change_password": False,
                "access_token": "test-token",
            }
            with self.assertRaises(TimeoutError):
                qa_model.evaluate()
            api.return_value.assert_called_with("auth/logout", {})
            env = run.call_args.kwargs["env"]
            self.assertNotIn("QA_PASSWORD", env)
            self.assertNotIn("QA_USERNAME", env)
            self.assertEqual(env["NEXAFLOW_EVAL_TOKEN"], "test-token")
            args = run.call_args.args[0]
            self.assertNotIn("test-token", str(args))
            self.assertIn("--metrics-only", args)
            self.assertEqual(args[args.index("--max-reported-tokens") + 1], "15000")

    def test_interrupted_soak_releases_watcher_and_stops_before_new_burst(self):
        with (
            patch.dict(
                "os.environ", {"QA_COMPOSE_PROJECT": "qa", "QA_SITE_URL": "http://localhost"}
            ),
            patch(
                "scripts.qa_soak.verify_staging", side_effect=[{"api": "first"}, {"api": "second"}]
            ),
            patch("scripts.qa_soak.monitor", side_effect=lambda *args: args[-1].wait(5)),
            patch("scripts.qa_soak.stage") as load,
            self.assertRaisesRegex(RuntimeError, "restarted"),
        ):
            qa_soak.observe({"version": "v1.0.0-rc.1"}, Path("unused"))
        load.assert_not_called()

    def test_load_invariants_and_latency(self):
        report = {
            "submitted": 8,
            "succeeded": 6,
            "cancelled": 1,
            "queue_expired": 1,
            "queue_overflow_http": 429,
            "fair_first_round_workspaces": 4,
            "workers": 2,
            "duplicate_deliveries": 8,
            "latency_seconds": {"p95": 11},
        }
        self.assertEqual(qa_load.validate(report, 8, 15)["p95_seconds"], 11)
        for change in (
            {"succeeded": 7},
            {"queue_overflow_http": 200},
            {"latency_seconds": {"p95": 16}},
            {"latency_seconds": {"p95": float("nan")}},
        ):
            with self.assertRaises(RuntimeError):
                qa_load.validate({**report, **change}, 8, 15)

    def test_probe_verifies_both_login_and_api_without_following_redirects(self):
        class Handler(BaseHTTPRequestHandler):
            redirect = False
            login = b'<html><input type="password"></html>'

            def log_message(self, *_):
                pass

            def do_GET(self):
                health = self.path == "/health"
                self.send_response(200 if health or not self.redirect else 302)
                self.send_header("Content-Type", "application/json" if health else "text/html")
                if self.redirect:
                    self.send_header("Location", "/health")
                self.end_headers()
                self.wfile.write(b'{"status":"ok"}' if health else self.login)

        with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server:
            url = f"http://127.0.0.1:{server.server_port}"
            thread = threading.Thread(target=server.serve_forever)
            thread.start()
            try:
                self.assertGreaterEqual(qa_health.probe(url), 0)
                Handler.login = b"<html>Maintenance</html>"
                with self.assertRaises(ValueError):
                    qa_health.probe(url)
                Handler.redirect = True
                with self.assertRaises(OSError):
                    qa_health.probe(url)
            finally:
                server.shutdown()
                thread.join()
        for url in (
            "http://example.org",
            "https://a:b@example.org",
            "https://example.org/login?token=x",
            "",
        ):
            with self.assertRaises(ValueError):
                qa_health.origin(url)

    def test_soak_tolerates_one_transient_failure_but_alerts_after_three(self):
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "health.json"
            with (
                patch("scripts.qa_health.probe", side_effect=TimeoutError),
                patch("scripts.qa_health.time.sleep"),
                self.assertRaises(SystemExit),
            ):
                qa_health.monitor("https://example.org", 86400, 60, output, 10)
            self.assertEqual(json.loads(output.read_text())["checks"], 3)
            clock = [0]
            with (
                patch("scripts.qa_health.probe", side_effect=[TimeoutError(), *([0.1] * 1440)]),
                patch("scripts.qa_health.time.monotonic", side_effect=lambda: clock[0]),
                patch(
                    "scripts.qa_health.time.sleep",
                    side_effect=lambda delay: clock.__setitem__(0, clock[0] + delay),
                ),
                patch.object(Path, "write_text"),
            ):
                qa_health.monitor("https://example.org", 86400, 60, output, 10)
            self.assertEqual(clock[0], 86400)

    def test_dashboard_never_copies_payloads_or_imputes_missing_values(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "live.json").write_text(
                json.dumps(
                    {
                        "pass_rate": 1,
                        "tokens": "<script>private</script>",
                        "trace_id": "private",
                    }
                )
            )
            current = qa_report.collect(root, 3, True)
            with patch.dict("os.environ", {"GITHUB_STEP_SUMMARY": ""}):
                qa_report.write_report(
                    root, current, [{"run": 2, "pass_rate": 0.75, "secret": "private"}]
                )
            page = (root / "index.html").read_text()
            self.assertIn("+25.00 pp", page)
            self.assertIn("—", page)
            self.assertNotIn("private", page + (root / "metrics.json").read_text())
            self.assertNotIn("tokens", current)


if __name__ == "__main__":
    unittest.main()
