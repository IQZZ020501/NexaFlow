"""Install the packaged asset on an ephemeral CI runner, with only synthetic data."""

from __future__ import annotations

import argparse
import ipaddress
import json
import os
import secrets
import subprocess
import tempfile
from pathlib import Path

from scripts.qa_containers import docker
from scripts.qa_health import probe
from scripts.qa_model import api
from scripts.release import ROOT

ORIGIN = "http://127.0.0.1:8080"


def fixture(content):
    for source, value in (
        ("CHANGE_ME_Postgres_123!", secrets.token_hex(24)),
        ("CHANGE_ME_Admin_123!", "Qa-" + secrets.token_hex(24) + "!"),
        ('&sandbox-api-key ""', '&sandbox-api-key "' + secrets.token_hex(32) + '"'),
        ("http://localhost:8080", "http://127.0.0.1:8080"),
        ('"8080:3000"', '"127.0.0.1:8080:3000"'),
    ):
        if content.count(source) != 1:
            raise ValueError(f"Unexpected deployment setting: {source}")
        content = content.replace(source, value)
    return content


def check_bootstrap(initial):
    """Activate the disposable first administrator through the published frontend."""
    request = api(ORIGIN)
    session = request("auth/login", {"username": "admin", "password": initial})
    if session["must_change_password"] is not True:
        raise RuntimeError("The initial password rotation was skipped.")
    password = "Qa1!" + secrets.token_hex(24)
    request(
        "auth/change-password",
        {"current_password": initial, "new_password": password},
        session["access_token"],
    )
    session = request("auth/login", {"username": "admin", "password": password})
    token = session["access_token"]
    me = request("auth/me", token=token)
    if session["must_change_password"] or me["memberships"]:
        raise RuntimeError("Unexpected first admin state.")
    workspace = request(
        "workspaces", {"name": "QA Workspace", "admin_user_id": me["user"]["id"]}, token
    )
    if not workspace["workspace"]["id"] or not request("auth/me", token=token)["memberships"]:
        raise RuntimeError("First workspace creation failed.")


def check_execution(identity, services):
    # Reach only this disposable project's bridge, with no published control-plane port.
    networks = json.loads(
        docker("inspect", "--format", "{{json .NetworkSettings.Networks}}", identity)
    )
    (network,) = networks.values()
    address = ipaddress.IPv4Address(network["IPAddress"])
    if not address.is_private or address.is_loopback or address.is_unspecified:
        raise ValueError("Unexpected OpenSandbox test bridge address.")
    environment = services["opensandbox"]["environment"]
    subprocess.run(
        [
            "uv",
            "run",
            "--locked",
            "python",
            "-m",
            "tests.execution.opensandbox_smoke",
            "--url",
            f"http://{address}:8088",
            "--image",
            services["execution-image"]["image"],
        ],
        cwd=ROOT / "backend",
        env={**os.environ, "OPENSANDBOX_API_KEY": environment["OPENSANDBOX_SERVER_API_KEY"]},
        timeout=900,
        check=True,
    )


def install(path):
    # This test uses the real OpenSandbox Docker socket. Never run on a shared daemon.
    if os.getenv("QA_RUNNER_ENVIRONMENT") != "github-hosted" or os.getenv("RUNNER_OS") != "Linux":
        raise RuntimeError("The full Compose test requires a disposable GitHub Linux runner.")
    content = fixture(path.read_text())
    project = "nf-test-" + secrets.token_hex(6)
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as temp:

        def compose(*args):
            return subprocess.run(
                [
                    "docker",
                    "compose",
                    "--project-directory",
                    temp,
                    "--env-file",
                    "/dev/null",
                    "-p",
                    project,
                    "-f",
                    "-",
                    *args,
                ],
                input=content,
                text=True,
                stdout=subprocess.PIPE,
                check=True,
                timeout=900,
            ).stdout

        config = json.loads(compose("config", "--format", "json"))
        for service in config["services"].values():
            for mount in service.get("volumes", []):
                source = Path(mount["source"])
                if source != Path("/var/run/docker.sock") and not source.resolve().is_relative_to(
                    temp
                ):
                    raise ValueError("Unexpected host mount in test installation")
        subprocess.run(
            [
                "sudo",
                "-n",
                "install",
                "-d",
                "-m",
                "0750",
                "-o",
                "10001",
                "-g",
                "10001",
                str(Path(temp) / "deploy/data/uploads"),
            ],
            check=True,
        )
        try:
            compose("pull", "--quiet")
            compose("up", "-d", "--wait", "--wait-timeout", "300")
            active = set(compose("ps", "--services", "--status", "running").splitlines())
            if active != {
                "frontend",
                "api",
                "worker",
                "agent-worker",
                "db",
                "redis",
                "qdrant",
                "opensandbox",
            }:
                raise RuntimeError("Unexpected resident service set")
            compose("exec", "-T", "api", "alembic", "current", "--check-heads")
            probe(ORIGIN)
            check_bootstrap(config["services"]["api"]["environment"]["BOOTSTRAP_ADMIN_PASSWORD"])
            check_execution(compose("ps", "-q", "opensandbox").strip(), config["services"])
            print("FRESH_COMPOSE_INSTALL_OK")
        finally:
            compose("down", "--volumes", "--timeout", "20")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("asset", type=Path)
    install(parser.parse_args().asset)
