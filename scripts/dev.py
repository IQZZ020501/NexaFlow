"""Start the complete NexaFlow local development stack."""

from __future__ import annotations

import argparse
import hashlib
import json
import logging
import os
import re
import secrets
import shlex
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import threading
import time
import tomllib
from dataclasses import dataclass
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import Request, urlopen

if sys.platform != "win32":
    if __package__:
        from . import dev_daemon
    else:
        import dev_daemon

ROOT = Path(__file__).resolve().parents[1]
VENDOR_IMAGES = tomllib.loads(
    (ROOT / "deploy" / "vendor-images.toml").read_text(encoding="utf-8")
)
LAUNCHER_PID = os.getppid()
SUPERVISOR_FD: int | None = None
BACKEND = ROOT / "backend"
# The root launcher can have its own .venv. Always use the backend project environment.
BACKEND_PYTHON = ("uv", "run", "--no-active", "python")
FRONTEND = ROOT / "frontend"
ENV_FILE = ROOT / ".env"
ENV_EXAMPLE = ROOT / ".env.example"
OPEN_SANDBOX_STATE_DIR = Path.home() / ".local" / "share" / "nexaflow-opensandbox"
OPEN_SANDBOX_CONFIG = OPEN_SANDBOX_STATE_DIR / "server.toml"
OPEN_SANDBOX_DEFAULT_URL = "http://127.0.0.1:8088"
OPEN_SANDBOX_DEFAULT_IMAGE = "nexaflow/execution:local"
OPEN_SANDBOX_HEADER = "OPEN-SANDBOX-API-KEY"
POSTGRES_DEFAULT_IMAGE = "nexaflow/postgres-pg-search:0.28.3"
BUILD_INPUTS_LABEL = "io.nexaflow.dev.build-inputs-sha256"
SENSITIVE_BACKEND_ENV_KEYS = {
    "DATABASE_URL",
    "JWT_SECRET_KEY",
    "MODEL_SECRET_KEY",
    "NF_FILE_SECRET_KEY",
    "OPENSANDBOX_API_KEY",
    "POSTGRES_PASSWORD",
    "BOOTSTRAP_ADMIN_PASSWORD",
}
# Values shipped by older .env.example templates; they are never valid keys.
SECRET_KEY_PLACEHOLDERS = (
    ("JWT_SECRET_KEY", "replace-with-a-random-32-byte-jwt-secret"),
    ("MODEL_SECRET_KEY", "replace-with-a-random-32-byte-model-secret"),
)

_PRINT_LOCK = threading.Lock()
_ANSI_ESCAPE = re.compile(r"\x1b\[[0-?]*[ -/]*[@-~]")
_LOG_LEVEL_PREFIX = re.compile(
    r"^(?:\[[^\]\n]+:\s*|\d{4}-\d{2}-\d{2}[^|\n]*\|\s*)?"
    r"(DEBUG|INFO|WARNING|WARN|ERROR|CRITICAL|FATAL)(?=\s*[:/|])"
)


class DevError(RuntimeError):
    """A local-development setup error with an actionable message."""


@dataclass(frozen=True)
class LocalImageBuild:
    """A locally built image and the repository inputs that determine it."""

    name: str
    image: str
    dockerfile: Path
    inputs: tuple[Path, ...]
    target: str | None = None


def log(message: str) -> None:
    with _PRINT_LOCK:
        print(message, flush=True)


def should_forward_log(line: str, minimum_level: int) -> bool:
    """Filter known process log formats while retaining plain diagnostics and tracebacks."""
    match = _LOG_LEVEL_PREFIX.match(_ANSI_ESCAPE.sub("", line).lstrip())
    return match is None or logging.getLevelNamesMapping()[match[1]] >= minimum_level


def development_log_level(values: dict[str, str]) -> int:
    level = os.getenv("LOG_LEVEL", values.get("LOG_LEVEL", "WARNING")).upper()
    if level not in {"DEBUG", "INFO", "WARNING", "ERROR", "CRITICAL"}:
        raise DevError("Invalid LOG_LEVEL. Choose DEBUG, INFO, WARNING, ERROR or CRITICAL.")
    return logging.getLevelNamesMapping()[level]


def read_env(path: Path) -> dict[str, str]:
    values: dict[str, str] = {}
    if not path.exists():
        return values
    for raw_line in path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        values[key.strip()] = value.strip().strip('"').strip("'")
    return values


def _write_private(path: Path, content: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    descriptor, temporary_name = tempfile.mkstemp(
        dir=path.parent, prefix=f".{path.name}.", text=True
    )
    temporary_path = Path(temporary_name)
    try:
        os.fchmod(descriptor, 0o600)
        with os.fdopen(descriptor, "w", encoding="utf-8") as stream:
            stream.write(content)
        os.replace(temporary_path, path)
    finally:
        temporary_path.unlink(missing_ok=True)


def set_env_value(path: Path, key: str, value: str) -> None:
    lines = path.read_text(encoding="utf-8").splitlines()
    pattern = re.compile(rf"^\s*{re.escape(key)}\s*=")
    replacement = f"{key}={value}"
    found = False
    updated: list[str] = []
    for line in lines:
        if pattern.match(line):
            updated.append(replacement)
            found = True
        else:
            updated.append(line)
    if not found:
        if updated and updated[-1]:
            updated.append("")
        updated.append(replacement)
    _write_private(path, "\n".join(updated) + "\n")


def ensure_env_file() -> dict[str, str]:
    if not ENV_FILE.exists():
        if not ENV_EXAMPLE.exists():
            raise DevError(f"Missing environment template: {ENV_EXAMPLE}")
        _write_private(ENV_FILE, ENV_EXAMPLE.read_text(encoding="utf-8"))
        log("[setup] Created .env from .env.example")

    values = read_env(ENV_FILE)
    if not values.get("BOOTSTRAP_ADMIN_PASSWORD") or values["BOOTSTRAP_ADMIN_PASSWORD"] == "NexaFlow@123..":
        set_env_value(ENV_FILE, "BOOTSTRAP_ADMIN_PASSWORD", f"Nxf!{secrets.token_urlsafe(24)}A1")
        log("[setup] Generated a private initial admin password in .env")
    # JWT_SECRET_KEY and MODEL_SECRET_KEY are created once and kept in
    # PostgreSQL, so this supervisor must never invent new values: replacing
    # them would invalidate sessions and orphan stored ciphertext. The current
    # template omits both keys; leftover placeholders from an older template are
    # cleared so they cannot be adopted as real keys.
    cleared = False
    for key, placeholder in SECRET_KEY_PLACEHOLDERS:
        if values.get(key) == placeholder:
            set_env_value(ENV_FILE, key, "")
            cleared = True
    if cleared:
        log(
            "[setup] Cleared template secret keys; the application creates and "
            "keeps them in PostgreSQL"
        )
    return read_env(ENV_FILE)


def _configured_server_key(path: Path) -> str:
    try:
        with path.open("rb") as stream:
            data = tomllib.load(stream)
        key = data["server"]["api_key"]
    except (OSError, KeyError, TypeError, tomllib.TOMLDecodeError) as exc:
        raise DevError(f"Invalid OpenSandbox configuration: {path}") from exc
    if not isinstance(key, str) or not key.strip():
        raise DevError(f"OpenSandbox configuration has no API key: {path}")
    return key


def is_managed_opensandbox_url(url: str) -> bool:
    try:
        parsed = urlsplit(url)
        port = parsed.port
    except ValueError:
        return False
    return (
        parsed.scheme == "http"
        and parsed.hostname in {"127.0.0.1", "localhost", "::1"}
        and port == 8088
        and parsed.path in {"", "/"}
        and not parsed.query
        and not parsed.fragment
        and not parsed.username
        and not parsed.password
    )


def run(
    command: list[str],
    *,
    cwd: Path = ROOT,
    env: dict[str, str] | None = None,
    input: str | None = None,
) -> None:
    if SUPERVISOR_FD is not None and dev_daemon.stopping(SUPERVISOR_FD):
        raise KeyboardInterrupt
    log(f"[setup] {shlex.join(command)}")
    try:
        subprocess.run(command, cwd=cwd, env=env, input=input, text=True, check=True)
    except subprocess.CalledProcessError as exc:
        raise DevError(
            f"Command failed with exit code {exc.returncode}: {shlex.join(command)}"
        ) from exc


def _is_ignored_build_input(path: Path) -> bool:
    return (
        "__pycache__" in path.parts
        or ".venv" in path.parts
        or path.suffix == ".pyc"
    )


def build_inputs_fingerprint(inputs: tuple[Path, ...]) -> str:
    """Hash the files and modes copied into a local development image."""
    candidates: set[Path] = set()
    for path in inputs:
        if not path.exists() and not path.is_symlink():
            raise DevError(f"Missing local image build input: {path}")
        candidates.add(path)
        if path.is_dir():
            candidates.update(path.rglob("*"))

    digest = hashlib.sha256()
    for path in sorted(candidates, key=lambda candidate: candidate.as_posix()):
        relative = path.relative_to(ROOT).as_posix()
        if _is_ignored_build_input(Path(relative)):
            continue
        metadata = path.lstat()
        digest.update(relative.encode("utf-8"))
        digest.update(b"\0")
        digest.update(f"{metadata.st_mode & 0o777:o}".encode("ascii"))
        digest.update(b"\0")
        if path.is_symlink():
            digest.update(b"link\0")
            digest.update(os.readlink(path).encode("utf-8"))
        elif path.is_dir():
            digest.update(b"directory")
        else:
            digest.update(b"file\0")
            with path.open("rb") as stream:
                while chunk := stream.read(1024 * 1024):
                    digest.update(chunk)
        digest.update(b"\0")
    return digest.hexdigest()


def docker_image_label(image: str, label: str) -> str | None:
    result = subprocess.run(
        [
            "docker",
            "image",
            "inspect",
            image,
            "--format",
            f'{{{{ index .Config.Labels "{label}" }}}}',
        ],
        cwd=ROOT,
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        text=True,
        check=False,
    )
    if result.returncode != 0:
        return None
    value = result.stdout.strip()
    return value if value and value != "<no value>" else None


def ensure_local_image(build: LocalImageBuild, *, force: bool = False) -> bool:
    """Build an image only when its declared repository inputs changed."""
    if "@sha256:" in build.image:
        raise DevError(f"Local development {build.name} image must use a buildable tag.")

    fingerprint = build_inputs_fingerprint(build.inputs)
    if not force and docker_image_label(build.image, BUILD_INPUTS_LABEL) == fingerprint:
        log(f"[setup] Reusing {build.name} image {build.image} (inputs unchanged)")
        return False

    command = [
        "docker",
        "build",
        "-f",
        str(build.dockerfile),
    ]
    if build.target:
        command.extend(["--target", build.target])
    command.extend(
        [
            "--label",
            f"{BUILD_INPUTS_LABEL}={fingerprint}",
            "-t",
            build.image,
            str(ROOT),
        ]
    )
    run(command)
    return True


def require_commands(*, infrastructure_only: bool = False) -> None:
    commands = ("docker", "uv") if infrastructure_only else ("docker", "uv", "bun")
    missing = [name for name in commands if shutil.which(name) is None]
    if missing:
        raise DevError(
            f"Install the missing local development commands: {', '.join(missing)}"
        )
    try:
        subprocess.run(
            ["docker", "info"],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            timeout=15,
            check=True,
        )
        subprocess.run(
            ["docker", "compose", "version"],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            timeout=15,
            check=True,
        )
    except (subprocess.CalledProcessError, subprocess.TimeoutExpired) as exc:
        raise DevError(
            "Docker Desktop/Engine is not running or Docker Compose v2 is unavailable."
        ) from exc


def _sandbox_diagnostic(values: dict[str, str]) -> str:
    """Check configuration without contacting hosts or materializing credentials."""
    hosts = (os.getenv("OPENSANDBOX_HOSTS") or values.get("OPENSANDBOX_HOSTS", "")).strip()
    if hosts:
        entries = json.loads(hosts)
        if not isinstance(entries, list) or not entries:
            raise ValueError
        for host in entries:
            if not isinstance(host, dict) or not host.get("url"):
                raise ValueError
            name = host["api_key_env"]
            if not (os.getenv(name) or values.get(name, "")).strip():
                raise ValueError
        return "external fleet configured (offline check)"
    url = (os.getenv("OPENSANDBOX_URL") or values.get("OPENSANDBOX_URL", "")).strip()
    key = (os.getenv("OPENSANDBOX_API_KEY") or values.get("OPENSANDBOX_API_KEY", "")).strip()
    if url and not is_managed_opensandbox_url(url):
        endpoint = urlsplit(url)
        if not key or endpoint.scheme not in {"http", "https"} or not endpoint.hostname:
            raise ValueError
        return "external host configured (offline check)"
    if not OPEN_SANDBOX_CONFIG.exists():
        return "local configuration will be created on first launch"
    configured = _configured_server_key(OPEN_SANDBOX_CONFIG)
    if key and configured != key:
        raise ValueError
    return "local configuration present"


def doctor(*, infrastructure_only: bool = False, no_sandbox: bool = False) -> int:
    """Summarize prerequisites without writing configuration or echoing private data."""
    failures = 0

    def check(label: str, passed: bool, hint: str) -> None:
        nonlocal failures
        if passed:
            log(f"[ok] {label}")
        else:
            failures += 1
            log(f"[failed] {label} — {hint}")

    def probe(*command: str) -> bool:
        try:
            result = subprocess.run(
                command, cwd=ROOT, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL, timeout=5, check=False,
            )
            return result.returncode == 0
        except (OSError, subprocess.TimeoutExpired):
            return False

    log("Local development diagnostics")
    for name in ("uv", "docker") if infrastructure_only else ("uv", "docker", "bun", "node"):
        check(name, shutil.which(name) is not None, f"Install {name} and check PATH.")
    if shutil.which("docker"):
        check("Docker Engine", probe("docker", "info"), "Start Docker and check its context.")
        check(
            "Docker Compose", probe("docker", "compose", "config", "--quiet"),
            "Check docker-compose.yml and install Docker Compose v2.23.1+.",
        )
    path = ENV_FILE if ENV_FILE.exists() else ENV_EXAMPLE
    try:
        values = read_env(path)
        if not values:
            raise ValueError
        if not infrastructure_only:
            development_log_level(values)
        check("Local .env" if path == ENV_FILE else ".env.example (first launch)", True, "")
    except (DevError, OSError, ValueError):
        check("Local configuration", False, "Check .env or .env.example and LOG_LEVEL.")
    else:
        if not infrastructure_only and not no_sandbox:
            try:
                check(f"OpenSandbox: {_sandbox_diagnostic(values)}", True, "")
            except (DevError, KeyError, TypeError, OSError, ValueError):
                check("OpenSandbox", False, "Check the host and key settings against the server configuration.")
    if not infrastructure_only:
        try:
            api = development_port("NEXAFLOW_DEV_API_PORT", 8000)
            web = development_port("NEXAFLOW_DEV_FRONTEND_PORT", 3000)
            require_development_ports(api, web)
            check(f"API port {api} and frontend port {web} available", True, "")
        except DevError as exc:
            check("Development ports", False, str(exc))
    log(f"Diagnostics complete ({failures} failed).")
    return int(failures > 0)


def ensure_local_opensandbox(
    values: dict[str, str],
    *,
    disable_sandbox: bool = False,
) -> tuple[dict[str, str], str]:
    if disable_sandbox:
        return values, "disabled"
    hosts = (os.environ.get("OPENSANDBOX_HOSTS") or values.get("OPENSANDBOX_HOSTS", "")).strip()
    if hosts:
        return values, "external"
    url = (os.environ.get("OPENSANDBOX_URL") or values.get("OPENSANDBOX_URL", "")).strip()
    if not url:
        url = OPEN_SANDBOX_DEFAULT_URL
    managed = is_managed_opensandbox_url(url)
    if not managed:
        key = (
            os.environ.get("OPENSANDBOX_API_KEY")
            or values.get("OPENSANDBOX_API_KEY", "")
        ).strip()
        if not key:
            raise DevError("OPENSANDBOX_API_KEY is required for the configured external OpenSandbox.")
        return values, "external"

    configured_key = _configured_server_key(OPEN_SANDBOX_CONFIG) if OPEN_SANDBOX_CONFIG.exists() else ""
    environment_key = (
        os.environ.get("OPENSANDBOX_API_KEY")
        or values.get("OPENSANDBOX_API_KEY", "")
    ).strip()
    if configured_key and environment_key and configured_key != environment_key:
        raise DevError(
            "The local OpenSandbox key does not match .env. Keep the existing private "
            f"configuration at {OPEN_SANDBOX_CONFIG} and align OPENSANDBOX_API_KEY."
        )
    api_key = configured_key or environment_key or secrets.token_urlsafe(48)
    if environment_key != api_key:
        set_env_value(ENV_FILE, "OPENSANDBOX_API_KEY", api_key)
        log("[setup] Stored the local OpenSandbox key in .env")
    if values.get("OPENSANDBOX_URL", "").strip() != url:
        set_env_value(ENV_FILE, "OPENSANDBOX_URL", url)
    image = values.get("OPENSANDBOX_IMAGE", "").strip() or OPEN_SANDBOX_DEFAULT_IMAGE
    if values.get("OPENSANDBOX_IMAGE", "").strip() != image:
        set_env_value(ENV_FILE, "OPENSANDBOX_IMAGE", image)

    if not OPEN_SANDBOX_CONFIG.exists():
        configure_env = os.environ.copy()
        configure_env["OPENSANDBOX_API_KEY"] = api_key
        run(
            [
                sys.executable,
                str(ROOT / "deploy" / "opensandbox" / "configure.py"),
                "--development",
                "--state-dir",
                str(OPEN_SANDBOX_STATE_DIR),
            ],
            env=configure_env,
        )
    else:
        content = OPEN_SANDBOX_CONFIG.read_text(encoding="utf-8")
        # Upgrade only the known generated default; preserve operator settings.
        if content.startswith((
            "# Generated for opensandbox-server==0.2.3;",
            "# Generated for opensandbox-server==1.3.1;",
        )):
            updated = re.sub(
                r"(?m)^max_sandbox_timeout_seconds = 360$",
                "max_sandbox_timeout_seconds = 1860",
                content,
                count=1,
            )
            for previous in (
                "opensandbox/execd:v1.0.22",
                (
                    "sandbox-registry.cn-zhangjiakou.cr.aliyuncs.com/opensandbox/execd"
                    "@sha256:6cf7dba2f21f0b536e100563d841ac58a9f31c2b0a081b7ac76796a24d6f47e2"
                ),
            ):
                updated = re.sub(
                    rf'(?m)^execd_image = "{re.escape(previous)}"$',
                    f'execd_image = "{VENDOR_IMAGES["execd"]}"',
                    updated,
                    count=1,
                )
            updated = re.sub(
                r'(?m)^\[egress\]\nimage = "opensandbox/egress:v1\.1\.7"$',
                f'[egress]\nimage = "{VENDOR_IMAGES["egress"]}"',
                updated,
                count=1,
            )
            config = tomllib.loads(updated)
            docker = config.get("docker", {})
            if "secure_runtime" not in config and not (
                "port_range_min" in docker or "port_range_max" in docker
            ):
                updated = updated.replace(
                    '[docker]\nnetwork_mode = "bridge"\npids_limit = 96\n',
                    '[docker]\nnetwork_mode = "bridge"\n'
                    "port_range_min = 20000\nport_range_max = 29999\npids_limit = 96\n",
                    1,
                )
            if updated != content:
                _write_private(OPEN_SANDBOX_CONFIG, updated)
                log(
                    "[setup] Updated the generated OpenSandbox configuration; "
                    "restart OpenSandbox if it is already running."
                )
    return read_env(ENV_FILE), "local"


def infrastructure_configuration(values: dict[str, str]) -> dict:
    """Reuse the single Compose topology with private host-development settings."""
    try:
        rendered = subprocess.run(
            [
                "docker",
                "compose",
                "-f",
                str(ROOT / "docker-compose.yml"),
                "config",
                "--format",
                "json",
            ],
            cwd=ROOT,
            check=True,
            capture_output=True,
            text=True,
        )
    except subprocess.CalledProcessError as exc:
        raise DevError("Cannot read the root Docker Compose configuration.") from exc
    services = json.loads(rendered.stdout)["services"]
    infrastructure = {name: services[name] for name in ("db", "redis", "qdrant")}
    for name, service in infrastructure.items():
        service["container_name"] = f"nexaflow-{name}"
        service.pop("networks", None)
    database = infrastructure["db"]
    database["image"] = (
        values.get("NEXAFLOW_POSTGRES_IMAGE", "").strip() or POSTGRES_DEFAULT_IMAGE
    )
    database["environment"] = {
        key: values.get(key, "nexaflow").replace("$", "$$")
        for key in ("POSTGRES_DB", "POSTGRES_USER", "POSTGRES_PASSWORD")
    }
    database["environment"]["TZ"] = "Asia/Shanghai"
    database["healthcheck"]["test"] = [
        "CMD-SHELL",
        'PGAPPNAME=nexaflow-healthcheck pg_isready -U "$$POSTGRES_USER" -d "$$POSTGRES_DB"',
    ]
    database["ports"] = [f"127.0.0.1:{values.get('POSTGRES_PORT', '5432')}:5432"]
    for name in ("redis", "qdrant"):
        infrastructure[name]["image"] = VENDOR_IMAGES[name]
    infrastructure["redis"]["ports"] = ["127.0.0.1:6379:6379"]
    infrastructure["qdrant"]["ports"] = ["127.0.0.1:6333:6333"]
    # Preserve the project and container names used by the former dev override.
    return {"name": "deploy", "services": infrastructure}


def start_infrastructure(
    values: dict[str, str], *, rebuild_images: bool = False
) -> None:
    ensure_local_image(
        LocalImageBuild(
            name="PostgreSQL",
            image=values.get("NEXAFLOW_POSTGRES_IMAGE", "").strip()
            or POSTGRES_DEFAULT_IMAGE,
            dockerfile=ROOT / "deploy" / "dockerfiles" / "postgres.Dockerfile",
            inputs=(ROOT / "deploy" / "dockerfiles" / "postgres.Dockerfile",),
        ),
        force=rebuild_images,
    )
    run(
        [
            "docker",
            "compose",
            "--project-directory",
            str(ROOT),
            "-f",
            "-",
            "up",
            "-d",
            "--wait",
            "db",
            "redis",
            "qdrant",
        ],
        input=json.dumps(infrastructure_configuration(values)),
    )


def docker_image_exists(image: str) -> bool:
    return subprocess.run(
        ["docker", "image", "inspect", image],
        cwd=ROOT,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        check=False,
    ).returncode == 0


def preload_opensandbox_images() -> None:
    """Keep first-run downloads out of the Agent's execution deadline."""
    with OPEN_SANDBOX_CONFIG.open("rb") as stream:
        config = tomllib.load(stream)
    for name, section, key in (
        ("execd", "runtime", "execd_image"),
        ("egress", "egress", "image"),
    ):
        image = VENDOR_IMAGES[name]
        if config.get(section, {}).get(key) != image:
            continue  # Leave operator-managed images alone.
        if not docker_image_exists(image):
            run(["docker", "pull", image])
        # Pulling by digest alone leaves Docker's image list without a short tag.
        tag = image.partition("@")[0].replace(":release-", ":")
        if not docker_image_exists(tag):
            run(["docker", "image", "tag", image, tag])


def prepare(
    values: dict[str, str],
    *,
    local_opensandbox: bool,
    rebuild_images: bool = False,
) -> None:
    run(["uv", "sync", "--no-active", "--dev", "--frozen"], cwd=BACKEND)
    run(["bun", "install", "--frozen-lockfile"], cwd=FRONTEND)
    start_infrastructure(values, rebuild_images=rebuild_images)
    if local_opensandbox:
        preload_opensandbox_images()
        image = (
            values.get("OPENSANDBOX_IMAGE", "").strip() or OPEN_SANDBOX_DEFAULT_IMAGE
        )
        ensure_local_image(
            LocalImageBuild(
                name="OpenSandbox runtime",
                image=image,
                dockerfile=ROOT / "deploy" / "dockerfiles" / "sandbox.Dockerfile",
                inputs=(
                    ROOT / ".dockerignore",
                    ROOT / "deploy" / "dockerfiles" / "sandbox.Dockerfile",
                    ROOT / "sandbox" / "pyproject.toml",
                    ROOT / "sandbox" / "uv.lock",
                    ROOT / "sandbox" / "runtime",
                    ROOT / "sandbox" / "skills",
                ),
            ),
            force=rebuild_images,
        )
    run([*BACKEND_PYTHON, "-m", "alembic", "upgrade", "head"], cwd=BACKEND)


def _request_status(url: str, *, headers: dict[str, str] | None = None) -> int | None:
    try:
        request = Request(url)
        for name, value in (headers or {}).items():
            request.add_unredirected_header(name, value)
        with urlopen(request, timeout=1) as response:
            return response.status
    except HTTPError as exc:
        return exc.code
    except (OSError, URLError):
        return None


def _port_available(port: int, *, frontend: bool = False) -> bool:
    try:
        with socket.create_server(("127.0.0.1", port)):
            pass
        if frontend:
            # Next listens on all interfaces. On macOS a loopback bind can
            # succeed even when a wildcard listener already owns this port.
            with socket.create_server(("0.0.0.0", port)):
                pass
            if socket.has_dualstack_ipv6():
                with socket.create_server(("::", port), family=socket.AF_INET6, dualstack_ipv6=True):
                    pass
        return True
    except OSError:
        return False


def development_port(name: str, default: int) -> int:
    configured = os.getenv(name, str(default))
    try:
        port = int(configured)
    except ValueError as exc:
        raise DevError(f"{name} must be an integer.") from exc
    if not 1 <= port <= 65535:
        raise DevError(f"{name} must be between 1 and 65535.")
    return port


def require_development_ports(api_port: int, frontend_port: int) -> None:
    if api_port == frontend_port:
        raise DevError("API and Frontend development ports must be different.")
    for label, port, variable in (
        ("API", api_port, "NEXAFLOW_DEV_API_PORT"),
        ("Frontend", frontend_port, "NEXAFLOW_DEV_FRONTEND_PORT"),
    ):
        if not _port_available(port, frontend=port == frontend_port):
            raise DevError(
                f"{label} port {port} is already in use. Stop the old "
                f"process or choose another port with {variable}."
            )


def supervisor_active() -> bool:
    if SUPERVISOR_FD is not None:
        return not dev_daemon.stopping(SUPERVISOR_FD)
    return os.getppid() == LAUNCHER_PID


@dataclass
class ManagedProcess:
    label: str
    process: subprocess.Popen[str]
    output_thread: threading.Thread

    @classmethod
    def start(
        cls,
        label: str,
        command: list[str],
        *,
        cwd: Path,
        env: dict[str, str],
        log_level: int = logging.WARNING,
    ) -> ManagedProcess:
        # The guard can still stop the service if this supervisor is killed
        # before its finally block runs.
        process = subprocess.Popen(
            [sys.executable, str(ROOT / "scripts/dev_process.py"), str(os.getpid()), *command],
            cwd=cwd,
            env=env,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            bufsize=1,
            start_new_session=True,
        )

        def forward_output() -> None:
            assert process.stdout is not None
            for line in process.stdout:
                if should_forward_log(line, log_level):
                    log(f"[{label}] {line.rstrip()}")

        thread = threading.Thread(target=forward_output, daemon=True)
        thread.start()
        return cls(label, process, thread)

    def stop(self) -> None:
        self.process.terminate()
        self.process.wait()
        self.output_thread.join(timeout=1)


def wait_for_http(
    label: str,
    url: str,
    *,
    process: ManagedProcess | None = None,
    headers: dict[str, str] | None = None,
    timeout: float = 120,
) -> None:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if not supervisor_active():
            raise DevError("Development launcher exited during startup.")
        status = _request_status(url, headers=headers)
        if status is not None and 200 <= status < 300:
            return
        if status in {401, 403}:
            raise DevError(f"{label} rejected the configured credentials.")
        if process is not None and process.process.poll() is not None:
            raise DevError(f"{label} exited with code {process.process.returncode} during startup.")
        time.sleep(0.25)
    raise DevError(f"Timed out waiting for {label}: {url}")


def start_stack(
    values: dict[str, str],
    *,
    sandbox_mode: str = "local",
    api_port: int,
    frontend_port: int,
) -> int:
    log_level = development_log_level(values)
    backend_env = os.environ.copy()
    if sandbox_mode == "disabled":
        backend_env["OPENSANDBOX_URL"] = ""
        backend_env["OPENSANDBOX_API_KEY"] = ""
        backend_env["OPENSANDBOX_HOSTS"] = ""
    else:
        for key in (
            "OPENSANDBOX_URL",
            "OPENSANDBOX_API_KEY",
            "OPENSANDBOX_IMAGE",
            "OPENSANDBOX_COMMAND_NETWORK",
            "OPENSANDBOX_COMMAND_DOMAINS",
            "OPENSANDBOX_EGRESS_DOMAINS",
            "OPENSANDBOX_HOSTS",
        ):
            if key in values and not os.environ.get(key):
                backend_env[key] = values[key]
    backend_env["PYTHONUNBUFFERED"] = "1"
    backend_env["TZ"] = "Asia/Shanghai"
    public_process_env = os.environ.copy()
    for key in SENSITIVE_BACKEND_ENV_KEYS:
        public_process_env.pop(key, None)
    hosts = (os.environ.get("OPENSANDBOX_HOSTS") or values.get("OPENSANDBOX_HOSTS", "")).strip()
    if hosts:
        try:
            for host in json.loads(hosts):
                public_process_env.pop(host["api_key_env"], None)
        except (ValueError, TypeError, KeyError) as exc:
            raise DevError("Invalid OPENSANDBOX_HOSTS configuration.") from exc
        public_process_env.pop("OPENSANDBOX_HOSTS", None)
    public_process_env["PYTHONUNBUFFERED"] = "1"
    public_process_env["TZ"] = "Asia/Shanghai"
    api_url = f"http://127.0.0.1:{api_port}"
    frontend_url = f"http://127.0.0.1:{frontend_port}"
    backend_env["PUBLIC_APP_URL"] = (
        os.environ.get("PUBLIC_APP_URL") or values.get("PUBLIC_APP_URL") or frontend_url
    ).rstrip("/")
    public_process_env["NEXAFLOW_API_PROXY"] = api_url
    public_process_env["PORT"] = str(frontend_port)

    opensandbox_url = backend_env.get("OPENSANDBOX_URL", "").rstrip("/")
    opensandbox_key = backend_env.get("OPENSANDBOX_API_KEY", "")
    opensandbox_hosts = backend_env.get("OPENSANDBOX_HOSTS", "").strip()
    managed: list[ManagedProcess] = []
    try:
        if sandbox_mode != "disabled" and not opensandbox_hosts and not opensandbox_key.strip():
            raise DevError("OPENSANDBOX_API_KEY is required to start OpenSandbox.")
        if sandbox_mode == "local":
            sandbox_list_url = f"{opensandbox_url or OPEN_SANDBOX_DEFAULT_URL}/v1/sandboxes"
            sandbox_headers = {OPEN_SANDBOX_HEADER: opensandbox_key}
            sandbox_status = _request_status(sandbox_list_url, headers=sandbox_headers)
            if sandbox_status in {401, 403}:
                raise DevError("The running OpenSandbox rejected OPENSANDBOX_API_KEY.")
            if sandbox_status is None:
                sandbox = ManagedProcess.start(
                    "sandbox",
                    [
                        "uv",
                        "tool",
                        "run",
                        "--from",
                        "opensandbox-server==1.3.1",
                        "opensandbox-server",
                        "--config",
                        str(OPEN_SANDBOX_CONFIG),
                    ],
                    cwd=ROOT,
                    env=public_process_env,
                    log_level=log_level,
                )
                managed.append(sandbox)
                wait_for_http(
                    "OpenSandbox",
                    sandbox_list_url,
                    process=sandbox,
                    headers=sandbox_headers,
                )
            elif not 200 <= sandbox_status < 300:
                raise DevError(f"OpenSandbox readiness check returned HTTP {sandbox_status}.")
            else:
                log("[setup] Reusing the running OpenSandbox control plane")
        elif sandbox_mode == "external" and opensandbox_url and not opensandbox_hosts:
            sandbox_list_url = f"{opensandbox_url}/v1/sandboxes"
            sandbox_status = _request_status(
                sandbox_list_url, headers={OPEN_SANDBOX_HEADER: opensandbox_key}
            )
            if sandbox_status in {401, 403}:
                raise DevError("The running OpenSandbox rejected OPENSANDBOX_API_KEY.")
            if sandbox_status is None:
                raise DevError("Configured OpenSandbox is unreachable.")
            if not 200 <= sandbox_status < 300:
                raise DevError(f"OpenSandbox readiness check returned HTTP {sandbox_status}.")
            log("[setup] Reusing the configured OpenSandbox control plane")

        require_development_ports(api_port, frontend_port)

        api = ManagedProcess.start(
            "api",
            [
                *BACKEND_PYTHON,
                "scripts/dev.py",
                "--host",
                "127.0.0.1",
                "--port",
                str(api_port),
            ],
            cwd=BACKEND,
            env=backend_env,
            log_level=log_level,
        )
        managed.append(api)
        wait_for_http("API", f"{api_url}/health", process=api)

        worker = ManagedProcess.start(
            "worker",
            [*BACKEND_PYTHON, "scripts/dev_worker.py"],
            cwd=BACKEND,
            env=backend_env,
            log_level=log_level,
        )
        managed.append(worker)

        frontend = ManagedProcess.start(
            "web",
            ["bun", "run", "dev"],
            cwd=FRONTEND,
            env=public_process_env,
            log_level=log_level,
        )
        managed.append(frontend)
        wait_for_http("Frontend", frontend_url, process=frontend)

        if SUPERVISOR_FD is not None:
            for item in managed:
                if item.process.poll() is not None:
                    raise DevError(f"{item.label} exited during startup.")
        log("")
        log("NexaFlow is ready:")
        log(f"  Web:      {frontend_url}")
        log(f"  API:      {api_url}")
        log(f"  OpenAPI:  {api_url}/docs")
        if sandbox_mode == "disabled":
            log("  Sandbox:  disabled for isolated testing")
        elif sandbox_mode == "external":
            log("  Sandbox:  external")
        if SUPERVISOR_FD is not None:
            log("Use make stop to stop this daemon.")
            dev_daemon.ready(SUPERVISOR_FD)
        else:
            log("Press Ctrl+C to stop the development processes.")

        # uv can itself be killed without forwarding a signal to this script.
        while supervisor_active():
            for item in managed:
                code = item.process.poll()
                if code is not None:
                    raise DevError(f"{item.label} exited unexpectedly with code {code}.")
            time.sleep(0.5)
        return 0
    except KeyboardInterrupt:
        log("\nStopping NexaFlow development processes...")
        return 0
    except (DevError, OSError, ValueError):
        for item in managed:
            code = item.process.poll()
            status = "running" if code is None else f"exited ({code})"
            log(f"[diagnostics] {item.label}: {status}")
        raise
    finally:
        for item in reversed(managed):
            item.stop()


def main(argv: list[str] | None = None) -> int:
    global SUPERVISOR_FD
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--doctor", action="store_true", help="check local development prerequisites")
    mode.add_argument("--daemon", action="store_true", help="start in the background and wait for readiness")
    mode.add_argument("--stop", action="store_true", help="stop this checkout's development daemon")
    mode.add_argument("--supervisor-fd", type=int, help=argparse.SUPPRESS)
    parser.add_argument(
        "--rebuild-images",
        action="store_true",
        help="re-run local PostgreSQL and OpenSandbox image builds",
    )
    mode.add_argument(
        "--infrastructure-only",
        action="store_true",
        help="start only host-development PostgreSQL, Redis and Qdrant",
    )
    sandbox_group = parser.add_mutually_exclusive_group()
    sandbox_group.add_argument(
        "--sandbox",
        action="store_true",
        help=argparse.SUPPRESS,  # Compatibility with earlier development commands.
    )
    sandbox_group.add_argument(
        "--no-sandbox",
        action="store_true",
        help="skip execution for an isolated test run without changing sandbox settings",
    )
    args = parser.parse_args(argv)
    if sys.platform == "win32":
        log("Native Windows is unsupported; run make dev inside WSL2.")
        return 2
    if args.doctor:
        return doctor(no_sandbox=args.no_sandbox)
    if args.stop or args.daemon:
        try:
            if args.stop:
                return dev_daemon.stop()
            options = []
            if args.no_sandbox:
                options.append("--no-sandbox")
            if args.rebuild_images:
                options.append("--rebuild-images")
            result = dev_daemon.start(options)
            if result == 1:
                doctor(no_sandbox=args.no_sandbox)
            return result
        except OSError:
            log("Cannot access private daemon state. Check deploy/data/dev and its permissions.")
            return 1
        except KeyboardInterrupt:
            return 130
    if args.supervisor_fd is not None:
        try:
            dev_daemon.validate(args.supervisor_fd)
        except (OSError, ValueError):
            log("Invalid background supervisor. Start it with make dev-daemon.")
            return 2
        SUPERVISOR_FD = args.supervisor_fd

    def terminate(_signum: int, _frame: object) -> None:
        raise KeyboardInterrupt

    signal.signal(signal.SIGTERM, terminate)
    signal.signal(signal.SIGHUP, terminate)
    try:
        require_commands(infrastructure_only=args.infrastructure_only)
        if args.infrastructure_only:
            start_infrastructure(ensure_env_file(), rebuild_images=args.rebuild_images)
            return 0
        api_port = development_port("NEXAFLOW_DEV_API_PORT", 8000)
        frontend_port = development_port("NEXAFLOW_DEV_FRONTEND_PORT", 3000)
        require_development_ports(api_port, frontend_port)
        values = ensure_env_file()
        values, sandbox_mode = ensure_local_opensandbox(
            values,
            disable_sandbox=args.no_sandbox,
        )
        prepare(
            values,
            local_opensandbox=sandbox_mode == "local",
            rebuild_images=args.rebuild_images,
        )
        if not supervisor_active():
            return 130
        return start_stack(
            values,
            sandbox_mode=sandbox_mode,
            api_port=api_port,
            frontend_port=frontend_port,
        )
    except KeyboardInterrupt:
        log("\nDevelopment startup interrupted.")
        return 130
    except (DevError, OSError, ValueError) as exc:
        log(f"\nDevelopment startup failed: {exc}")
        if SUPERVISOR_FD is None:
            doctor(infrastructure_only=args.infrastructure_only, no_sandbox=args.no_sandbox)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
