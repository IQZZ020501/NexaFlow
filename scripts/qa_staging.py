"""Confirm the dedicated staging Compose project is running the reviewed RC."""

from __future__ import annotations

import json
import os
import re
from pathlib import Path

from scripts.qa_containers import docker
from scripts.release import REGISTRY, REPOSITORIES, validate_version


def verify_staging(project, record):
    if not re.fullmatch(r"[a-z0-9][a-z0-9_-]*", project):
        raise ValueError("An explicit staging Compose project is required.")
    version = record["version"]
    validate_version(version)
    started = {}
    for service in (
        "api",
        "frontend",
        "worker",
        "agent-worker",
        "db",
        "execution-image",
        "opensandbox",
        "redis",
        "qdrant",
    ):
        component = {"db": "postgres", "execution-image": "sandbox"}.get(service, "app")
        # Docker may omit its default registry in Config.Image and RepoDigests.
        repository = f"{REGISTRY}/{REPOSITORIES[component]}".removeprefix("docker.io/")
        ids = (
            docker(
                "ps",
                "-aq",
                "--filter",
                f"label=com.docker.compose.project={project}",
                "--filter",
                f"label=com.docker.compose.service={service}",
            )
            .decode()
            .splitlines()
        )
        if not ids:
            raise RuntimeError(f"Missing staging service: {service}")
        for identity in ids:
            status = (
                docker(
                    "inspect",
                    "--format",
                    "{{.Config.Image}} {{.Image}} {{.State.Status}} {{.State.ExitCode}} "
                    "{{.State.StartedAt}} {{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}",
                    identity,
                )
                .decode()
                .split()
            )
            tag, image, state, exit_code, timestamp, health = status
            expected = "exited" if service == "execution-image" else "running"
            if state != expected or exit_code != "0" or health not in {"healthy", "none"}:
                raise RuntimeError(f"Unhealthy staging service: {service}")
            started[identity] = timestamp
            if service in {"opensandbox", "redis", "qdrant"}:
                continue
            if tag.removeprefix("docker.io/") != f"{repository}:{version}":
                raise RuntimeError(f"Unexpected staging version or status: {service}")
            digests = json.loads(
                docker("image", "inspect", "--format", "{{json .RepoDigests}}", image)
            )
            expected_digest = f"{repository}@{record['digests'][component]}"
            if not any(ref.removeprefix("docker.io/") == expected_digest for ref in digests):
                raise RuntimeError(f"Unexpected staging digest: {service}")
    return started


if __name__ == "__main__":
    record = json.loads((Path(os.environ["RUNNER_TEMP"]) / "candidate/release.json").read_text())
    if record["version"] != os.environ["CANDIDATE"]:
        raise ValueError("Unexpected staging release.")
    verify_staging(os.environ["QA_COMPOSE_PROJECT"], record)
