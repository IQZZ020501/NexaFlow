"""Validate the single-file split-container deployment topology and isolation."""

from __future__ import annotations

import ipaddress
import json
import os
import runpy
import subprocess
import tempfile
import tomllib
import unittest
from pathlib import Path
from unittest.mock import patch

from deploy.opensandbox.configure import server_config
from scripts.release import REGISTRY, REPOSITORIES, VENDOR_IMAGES, validate_version

ROOT = Path(__file__).resolve().parents[1]
APP_DOCKERFILE = ROOT / "deploy" / "dockerfiles" / "app.Dockerfile"


class ComposeTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        rendered = subprocess.run(
            ["docker", "compose", "config", "--format", "json"],
            cwd=ROOT,
            check=True,
            capture_output=True,
            text=True,
        )
        cls.config = json.loads(rendered.stdout)

    def test_only_opensandbox_config_remains_inline(self) -> None:
        self.assertEqual(set(self.config.get("configs", {})), {"opensandbox"})

    def test_default_topology_includes_isolated_opensandbox_and_preloads(self) -> None:
        services = self.config["services"]
        resident = {
            name for name, service in services.items() if service["restart"] != "no"
        }
        oneshot = {
            name for name, service in services.items() if service["restart"] == "no"
        }
        self.assertEqual(
            resident,
            {
                "api",
                "frontend",
                "worker",
                "agent-worker",
                "db",
                "redis",
                "qdrant",
                "opensandbox",
            },
        )
        self.assertEqual(
            oneshot,
            {"execution-image", "execd-image", "egress-image", "migrate"},
        )
        for name, service in services.items():
            self.assertNotIn("profiles", service)
            if name != "opensandbox":
                self.assertFalse(
                    any("docker.sock" in v["target"] for v in service.get("volumes", []))
                )
        sandbox_service = services["opensandbox"]
        self.assertNotIn("ports", sandbox_service)
        self.assertTrue(
            any(
                volume["target"] == "/var/run/docker.sock"
                for volume in sandbox_service.get("volumes", [])
            )
        )
        for image_service in ("execution-image", "execd-image", "egress-image"):
            self.assertEqual(
                sandbox_service["depends_on"][image_service]["condition"],
                "service_completed_successfully",
            )
        for name in ("migrate", "api", "worker", "agent-worker"):
            with self.subTest(service=name):
                self.assertEqual(
                    services[name]["depends_on"]["opensandbox"]["condition"],
                    "service_healthy",
                )
                env = services[name]["environment"]
                self.assertEqual(env["OPENSANDBOX_URL"], "http://opensandbox:8088")
                self.assertEqual(
                    env["OPENSANDBOX_API_KEY"],
                    sandbox_service["environment"]["OPENSANDBOX_SERVER_API_KEY"],
                )

    def test_control_plane_readiness_requires_authenticated_access(self) -> None:
        test = self.config["services"]["opensandbox"]["healthcheck"]["test"]
        self.assertEqual(test[:3], ["CMD", "python", "-c"])
        directory = self.enterContext(tempfile.TemporaryDirectory())
        probe = Path(directory) / "probe.py"
        probe.write_text(test[3], encoding="utf-8")
        for key in ("", "  ", "CHANGE_ME_123", "REPLACE_WITH_SANDBOX_API_KEY"):
            with (
                self.subTest(key=key),
                patch.dict(os.environ, {"OPENSANDBOX_SERVER_API_KEY": key}),
                patch("urllib.request.urlopen") as urlopen,
                self.assertRaisesRegex(SystemExit, "x-settings.sandbox-api-key"),
            ):
                runpy.run_path(str(probe))
            urlopen.assert_not_called()
        for status in (200, 403):
            with (
                self.subTest(status=status),
                patch.dict(os.environ, {"OPENSANDBOX_SERVER_API_KEY": "test-key"}),
                patch("urllib.request.urlopen") as urlopen,
                self.assertRaises(SystemExit) as exit_code,
            ):
                urlopen.return_value.__enter__.return_value.status = status
                runpy.run_path(str(probe))
            self.assertEqual(exit_code.exception.code, 0 if status == 200 else 1)
            request = urlopen.call_args.args[0]
            self.assertEqual(request.full_url, "http://127.0.0.1:8088/v1/sandboxes")
            self.assertEqual(request.get_header("Open-sandbox-api-key"), "test-key")

    def test_backend_services_dependencies_isolation_and_commands(self) -> None:
        services = self.config["services"]
        for name in ("api", "worker", "agent-worker"):
            with self.subTest(service=name):
                service = services[name]
                depends = service["depends_on"]
                self.assertEqual(
                    depends["migrate"]["condition"], "service_completed_successfully"
                )
                for dep in ("redis", "qdrant"):
                    self.assertEqual(depends[dep]["condition"], "service_healthy")
                self.assertEqual(service["cap_drop"], ["ALL"])
                self.assertIn("no-new-privileges:true", service["security_opt"])
                volumes = service.get("volumes", [])
                self.assertTrue(
                    any(volume["target"] == "/data/knowledge" for volume in volumes)
                )
                self.assertFalse(
                    any("docker.sock" in volume["target"] for volume in volumes)
                )

        api = services["api"]
        self.assertEqual(
            " ".join(api["command"]),
            "uvicorn app.main:app --host 0.0.0.0 --port 8000 "
            "--timeout-graceful-shutdown 8",
        )
        api_health = " ".join(api["healthcheck"]["test"])
        self.assertIn("http://127.0.0.1:8000/health", api_health)

        worker = services["worker"]
        self.assertIn("scripts/worker.py", worker["command"])
        self.assertIn("--role=background", worker["command"])
        self.assertIn("--autoscale=10,0", worker["command"])
        self.assertIn("--hostname=background@%h", worker["command"])
        self.assertEqual(worker["environment"]["AUTOSCALE_KEEPALIVE"], "5")
        self.assertIn("background@", worker["healthcheck"]["test"][-1])

        agent_worker = services["agent-worker"]
        self.assertIn("scripts/worker.py", agent_worker["command"])
        self.assertIn("--role=agents", agent_worker["command"])
        self.assertIn("--hostname=agents@%h", agent_worker["command"])
        self.assertIn("agents@", agent_worker["healthcheck"]["test"][-1])
        for service in (worker, agent_worker):
            # Ping the named worker via CELERY_BROKER_URL without importing the app.
            self.assertEqual(
                service["environment"]["CELERY_BROKER_URL"], "redis://redis:6379/0"
            )
            self.assertTrue(service["healthcheck"]["test"][-1].startswith("celery inspect "))
        self.assertNotIn("--beat", agent_worker["command"])
        self.assertNotIn("container_name", agent_worker)
        self.assertNotIn("ports", agent_worker)
        self.assertNotIn("profiles", agent_worker)
        self.assertEqual(
            agent_worker["environment"]["DATABASE_URL"],
            api["environment"]["DATABASE_URL"],
        )

    def test_service_images_use_version_tags_only(self) -> None:
        for name, service in self.config["services"].items():
            with self.subTest(service=name):
                self.assertRegex(service["image"], r"^[^@\s]+:(?:release-|v)?\d+\.\d+\.\d+[\w.-]*$")
        sandbox = self.config["services"]["execution-image"]["image"]
        for name in ("migrate", "api", "worker", "agent-worker"):
            self.assertEqual(
                self.config["services"][name]["environment"]["OPENSANDBOX_IMAGE"],
                sandbox,
            )

    def test_first_party_images_match_the_compose_release(self) -> None:
        with (ROOT / "docker-compose.yml").open(encoding="utf-8") as compose:
            header = compose.readline().strip()
        prefix = "# NexaFlow release "
        self.assertTrue(header.startswith(prefix))
        version = header.removeprefix(prefix)
        validate_version(version)
        # The published beta.1 template stays on ACR until the next asset sync.
        registry = (
            "registry.cn-shanghai.aliyuncs.com/ai-studios"
            if version == "v0.1.0-beta.1"
            else REGISTRY
        )
        for component, repository in REPOSITORIES.items():
            with self.subTest(component=component):
                self.assertEqual(
                    self.config["x-images"][component], f"{registry}/{repository}:{version}"
                )

    def test_compose_omits_retired_managed_user_password(self) -> None:
        self.assertNotIn("managed-user-password", self.config["x-settings"])
        for service in self.config["services"].values():
            self.assertNotIn(
                "MANAGED_USER_INITIAL_PASSWORD", service.get("environment", {})
            )

    def test_workers_have_distinct_celery_node_names(self) -> None:
        services = self.config["services"]
        names = [
            next(
                (
                    value
                    for value in services[label]["command"]
                    if value.startswith("--hostname=")
                ),
                None,
            )
            for label in ("worker", "agent-worker")
        ]
        self.assertNotIn(None, names)
        self.assertNotEqual(*names)

    def test_frontend_isolation_proxy_and_healthcheck(self) -> None:
        frontend = self.config["services"]["frontend"]
        self.assertEqual(
            frontend["depends_on"]["api"]["condition"], "service_healthy"
        )
        self.assertEqual(frontend["working_dir"], "/opt/frontend")
        self.assertEqual(frontend["cap_drop"], ["ALL"])
        self.assertIn("no-new-privileges:true", frontend["security_opt"])
        self.assertEqual(frontend.get("volumes", []), [])
        self.assertEqual([port["target"] for port in frontend["ports"]], [3000])

        self.assertEqual(
            frontend["command"],
            [
                "/opt/node/bin/node",
                "--require",
                "/opt/frontend/forwarded-peer.cjs",
                "server.js",
            ],
        )

        frontend_health = " ".join(frontend["healthcheck"]["test"])
        self.assertIn("http://127.0.0.1:3000/health", frontend_health)

        env = frontend["environment"]
        self.assertEqual(env["NEXAFLOW_API_PROXY"], "http://api:8000")
        self.assertEqual(env["HOSTNAME"], "0.0.0.0")
        self.assertEqual(env["NODE_ENV"], "production")
        self.assertEqual(env["NEXT_TELEMETRY_DISABLED"], "1")
        self.assertEqual(env["TZ"], "Asia/Shanghai")
        self.assertIn("NEXAFLOW_TRUSTED_PROXY_IP", env)

        for secret in (
            "POSTGRES_PASSWORD",
            "OPENSANDBOX_API_KEY",
            "BOOTSTRAP_ADMIN_PASSWORD",
            "OBJECT_STORAGE_SECRET_KEY",
            "DATABASE_URL",
        ):
            self.assertNotIn(secret, env)

    def test_api_starting_first_cannot_claim_the_frontend_address(self) -> None:
        network = self.config["networks"]["frontend-api"]["ipam"]["config"][0]
        subnet = ipaddress.ip_network(network["subnet"])
        addresses = set()
        for name in ("api", "frontend"):
            endpoint = self.config["services"][name]["networks"]["frontend-api"]
            self.assertTrue(endpoint and endpoint.get("ipv4_address"), name)
            address = ipaddress.ip_address(endpoint["ipv4_address"])
            self.assertIn(address, subnet.hosts())
            self.assertNotIn(address, addresses)
            addresses.add(address)

    def test_api_trusts_only_the_frontend_peer(self) -> None:
        services = self.config["services"]
        api = services["api"]
        frontend = services["frontend"]
        self.assertEqual(api["image"], frontend["image"])
        self.assertEqual(set(api["networks"]), {"default", "frontend-api"})
        self.assertEqual(set(frontend["networks"]), {"frontend-api"})
        peer = frontend["networks"]["frontend-api"]["ipv4_address"]
        self.assertEqual(api["environment"]["FORWARDED_ALLOW_IPS"], peer)

    def test_services_use_china_standard_time(self) -> None:
        for name in (
            "api",
            "frontend",
            "worker",
            "agent-worker",
            "migrate",
            "db",
            "redis",
            "qdrant",
        ):
            self.assertEqual(
                self.config["services"][name]["environment"]["TZ"], "Asia/Shanghai"
            )
        self.assertEqual(
            self.config["services"]["opensandbox"]["environment"]["TZ"],
            "Asia/Shanghai",
        )
        command = self.config["services"]["db"]["command"]
        self.assertIn("timezone=Asia/Shanghai", command)
        self.assertIn("log_timezone=Asia/Shanghai", command)
        self.assertIn("shared_preload_libraries=pg_search", command)

    def test_sidecars_match_their_published_or_development_images(self) -> None:
        image = self.config["services"]["execd-image"]["image"]
        deployed = tomllib.loads(self.config["configs"]["opensandbox"]["content"])
        self.assertEqual(deployed["runtime"]["execd_image"], image)
        self.assertEqual(
            deployed["egress"]["image"], self.config["services"]["egress-image"]["image"]
        )
        with tempfile.TemporaryDirectory(prefix="nexaflow-compose-test-") as directory:
            for development in (True, False):
                with self.subTest(development=development):
                    generated = tomllib.loads(
                        server_config(
                            Path(directory), "local-test-key", development=development
                        )
                    )
                    self.assertEqual(generated["runtime"]["execd_image"], VENDOR_IMAGES["execd"])
                    self.assertEqual(generated["egress"]["image"], VENDOR_IMAGES["egress"])

    def test_app_dockerfile_uses_api_service_upstream_for_frontend_build(self) -> None:
        dockerfile = APP_DOCKERFILE.read_text(encoding="utf-8")
        self.assertIn("ARG NEXAFLOW_API_PROXY=http://api:8000", dockerfile)


if __name__ == "__main__":
    unittest.main()
