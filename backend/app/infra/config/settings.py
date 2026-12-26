import os
import re
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import urlsplit

from sqlalchemy.engine import URL, make_url
from sqlalchemy.exc import ArgumentError

from app.infra.config.execution_hosts import SandboxHost, host_settings, parse_hosts

ENV_FILE = Path(__file__).resolve().parents[4] / ".env"


def _database_url_from_env() -> str:
    configured_url = os.getenv("DATABASE_URL", "").strip()
    if configured_url:
        try:
            parsed_url = make_url(configured_url)
        except ArgumentError as exc:
            raise RuntimeError("Invalid DATABASE_URL.") from exc
        if parsed_url.drivername.startswith("postgresql"):
            expected = {
                "POSTGRES_USER": parsed_url.username,
                "POSTGRES_PASSWORD": parsed_url.password,
                "POSTGRES_DB": parsed_url.database,
            }
            mismatched = [
                key
                for key, actual in expected.items()
                if key in os.environ and os.environ[key] != actual
            ]
            if mismatched:
                raise RuntimeError(
                    "DATABASE_URL must match the configured PostgreSQL components: "
                    f"{', '.join(mismatched)}."
                )
        return configured_url

    try:
        port = int(os.getenv("POSTGRES_PORT", "5432"))
    except ValueError as exc:
        raise RuntimeError("POSTGRES_PORT must be an integer.") from exc
    if not 1 <= port <= 65535:
        raise RuntimeError("POSTGRES_PORT must be between 1 and 65535.")
    return URL.create(
        "postgresql+psycopg",
        username=os.getenv("POSTGRES_USER", "nexaflow"),
        password=os.getenv("POSTGRES_PASSWORD", "nexaflow"),
        host=os.getenv("POSTGRES_HOST", "localhost"),
        port=port,
        database=os.getenv("POSTGRES_DB", "nexaflow"),
    ).render_as_string(hide_password=False)


def load_env_file(path: Path = ENV_FILE) -> None:
    if not path.exists():
        return

    for raw_line in path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        key = key.strip()
        value = value.strip().strip('"').strip("'")
        if key and key not in os.environ:
            os.environ[key] = value


@dataclass(frozen=True)
class Settings:
    """Process configuration plus stable product/runtime policy defaults.

    Deployment boundaries are loaded from the environment. Stable local service
    and policy values stay here so a normal installation does not need to copy a
    large tuning surface into ``.env``. Existing environment overrides remain
    supported for controlled deployments and backward compatibility.

    ``JWT_SECRET_KEY`` and ``MODEL_SECRET_KEY`` are the only deployment secrets
    that are created once and then kept in PostgreSQL (``platform_secrets``);
    the environment values here only seed an empty store on first start.
    """

    database_url: str
    bootstrap_admin_username: str
    bootstrap_admin_email: str
    bootstrap_admin_name: str
    bootstrap_admin_password: str
    jwt_secret_key: str = ""
    model_secret_key: str = ""
    knowledge_storage_dir: Path | None = Path("./storage/knowledge")
    qdrant_url: str = "http://127.0.0.1:6333"
    qdrant_api_key: str = ""
    searxng_url: str = ""
    celery_broker_url: str = "redis://localhost:6379/0"
    celery_task_always_eager: bool = False
    mcp_allow_private_networks: bool = False
    models_allow_private_networks: bool = False
    mcp_request_timeout_seconds: float = 30.0
    model_request_timeout_seconds: float = 60.0
    agent_tool_timeout_seconds: float = 30.0
    agent_run_timeout_seconds: float = 300.0
    agent_max_turns: int = 8
    agent_max_tool_calls: int = 12
    agent_shell_max_turns: int = 36
    agent_shell_max_tool_calls: int = 64
    agent_shell_run_timeout_seconds: float = 900.0
    agent_max_knowledge_calls: int = 6
    agent_max_knowledge_rounds: int = 3
    agent_max_model_tokens: int = 100_000
    agent_executor_lease_seconds: int = 90
    agent_executor_heartbeat_seconds: int = 30
    agent_event_poll_seconds: float = 0.5
    run_concurrency: int = 24
    run_workspace_concurrency: int = 12
    run_consumer_concurrency: int = 4
    run_queue_size: int = 1000
    run_workspace_queue_size: int = 100
    run_queue_wait_seconds: float = 300
    model_concurrency: int = 16
    model_global_concurrency: int = 24
    agent_external_agent_runs_per_minute: int = 300
    agent_external_consumer_runs_per_minute: int = 30
    object_storage_backend: str = "local"
    object_storage_bucket: str = ""
    object_storage_endpoint: str = ""
    object_storage_region: str = "us-east-1"
    object_storage_access_key: str = ""
    object_storage_secret_key: str = ""
    opensandbox_url: str = "http://127.0.0.1:8088"
    opensandbox_api_key: str = ""
    opensandbox_hosts: tuple[SandboxHost, ...] = ()
    opensandbox_host_id: str = "local"
    opensandbox_image: str = "nexaflow/execution:local"
    workflow_http_domains: tuple[str, ...] = ()
    opensandbox_egress_domains: tuple[str, ...] = ()
    opensandbox_command_network: str = "offline"
    opensandbox_command_domains: tuple[str, ...] = ()
    # Live sandboxes allowed across all workers; 0 leaves creation unbounded.
    opensandbox_max_sandboxes: int = 0
    opensandbox_memory_budget_mib: int = 0
    opensandbox_cpu_budget: int = 0
    opensandbox_warm_pool_size: int = 0
    opensandbox_max_sandboxes_per_consumer: int = 2
    # Console Runs share the same per-consumer bound as public/API Runs so a
    # single workspace cannot occupy the whole deployment.
    opensandbox_max_sandboxes_per_workspace: int = 2
    # The control plane key grants execution-host control. Plaintext HTTP
    # sends it in every request, so production requires TLS unless the
    # operator explicitly opts out for a loopback-only control plane.
    opensandbox_allow_insecure_http: bool = False
    # Rendering and Skill execution share a bounded execution budget.
    artifact_sandbox_timeout_seconds: float = 30.0
    jwt_expires_minutes: int = 1440
    refresh_token_expires_days: int = 30
    public_app_url: str = "http://localhost:8080"
    cors_origins: tuple[str, ...] = ()
    db_pool_size: int = 10
    db_max_overflow: int = 20
    db_pool_recycle: int = 1800
    environment: str = "development"
    log_level: str = "INFO"

    @property
    def execution_enabled(self) -> bool:
        """Whether an OpenSandbox execution plane is configured."""
        if self.opensandbox_hosts:
            return bool(self.opensandbox_image.strip())
        return bool(
            self.opensandbox_url.strip()
            and self.opensandbox_api_key.strip()
            and self.opensandbox_image.strip()
        )

    @classmethod
    def from_env(cls, require_bootstrap: bool = True) -> "Settings":
        load_env_file()
        configured_storage_dir = os.getenv("KNOWLEDGE_STORAGE_DIR")
        knowledge_storage_dir = cls.knowledge_storage_dir
        if configured_storage_dir is not None:
            knowledge_storage_dir = (
                Path(configured_storage_dir) if configured_storage_dir else None
            )
        origins = tuple(
            origin.strip()
            for origin in os.getenv("CORS_ORIGINS", "").split(",")
            if origin.strip()
        )
        settings = cls(
            database_url=_database_url_from_env(),
            jwt_secret_key=os.getenv("JWT_SECRET_KEY", ""),
            bootstrap_admin_username=os.getenv("BOOTSTRAP_ADMIN_USERNAME", ""),
            bootstrap_admin_email=os.getenv("BOOTSTRAP_ADMIN_EMAIL", ""),
            bootstrap_admin_name=os.getenv("BOOTSTRAP_ADMIN_NAME", ""),
            bootstrap_admin_password=os.getenv("BOOTSTRAP_ADMIN_PASSWORD", ""),
            model_secret_key=os.getenv("MODEL_SECRET_KEY", ""),
            knowledge_storage_dir=knowledge_storage_dir,
            qdrant_url=os.getenv("QDRANT_URL", cls.qdrant_url),
            qdrant_api_key=os.getenv("QDRANT_API_KEY", ""),
            searxng_url=os.getenv("SEARXNG_URL", "").strip().rstrip("/"),
            celery_broker_url=os.getenv("CELERY_BROKER_URL", cls.celery_broker_url),
            celery_task_always_eager=os.getenv("CELERY_TASK_ALWAYS_EAGER", "").lower()
            in {"1", "true", "yes"},
            mcp_allow_private_networks=os.getenv("MCP_ALLOW_PRIVATE_NETWORKS", "").lower()
            in {"1", "true", "yes"},
            models_allow_private_networks=os.getenv(
                "MODELS_ALLOW_PRIVATE_NETWORKS", ""
            ).lower()
            in {"1", "true", "yes"},
            mcp_request_timeout_seconds=float(
                os.getenv("MCP_REQUEST_TIMEOUT_SECONDS", "30")
            ),
            model_request_timeout_seconds=float(
                os.getenv("MODEL_REQUEST_TIMEOUT_SECONDS", "60")
            ),
            agent_tool_timeout_seconds=float(
                os.getenv("AGENT_TOOL_TIMEOUT_SECONDS", "30")
            ),
            agent_run_timeout_seconds=float(
                os.getenv("AGENT_RUN_TIMEOUT_SECONDS", "300")
            ),
            agent_max_turns=int(os.getenv("AGENT_MAX_TURNS", "8")),
            agent_max_tool_calls=int(os.getenv("AGENT_MAX_TOOL_CALLS", "12")),
            agent_shell_max_turns=int(os.getenv("AGENT_SHELL_MAX_TURNS", "36")),
            agent_shell_max_tool_calls=int(os.getenv("AGENT_SHELL_MAX_TOOL_CALLS", "64")),
            agent_shell_run_timeout_seconds=float(os.getenv("AGENT_SHELL_RUN_TIMEOUT_SECONDS", "900")),
            agent_max_knowledge_calls=int(
                os.getenv("AGENT_MAX_KNOWLEDGE_CALLS", "6")
            ),
            agent_max_knowledge_rounds=int(
                os.getenv("AGENT_MAX_KNOWLEDGE_ROUNDS", "3")
            ),
            agent_max_model_tokens=int(
                os.getenv("AGENT_MAX_MODEL_TOKENS", "100000")
            ),
            agent_executor_lease_seconds=int(
                os.getenv("AGENT_EXECUTOR_LEASE_SECONDS", "90")
            ),
            agent_executor_heartbeat_seconds=int(
                os.getenv("AGENT_EXECUTOR_HEARTBEAT_SECONDS", "30")
            ),
            agent_event_poll_seconds=float(
                os.getenv("AGENT_EVENT_POLL_SECONDS", "0.5")
            ),
            run_concurrency=int(os.getenv("RUN_CONCURRENCY", "24")),
            run_workspace_concurrency=int(os.getenv("RUN_WORKSPACE_CONCURRENCY", "12")),
            run_consumer_concurrency=int(os.getenv("RUN_CONSUMER_CONCURRENCY", "4")),
            run_queue_size=int(os.getenv("RUN_QUEUE_SIZE", "1000")),
            run_workspace_queue_size=int(os.getenv("RUN_WORKSPACE_QUEUE_SIZE", "100")),
            run_queue_wait_seconds=float(os.getenv("RUN_QUEUE_WAIT_SECONDS", "300")),
            model_concurrency=int(os.getenv("MODEL_CONCURRENCY", "16")),
            model_global_concurrency=int(os.getenv("MODEL_GLOBAL_CONCURRENCY", "24")),
            agent_external_agent_runs_per_minute=int(
                os.getenv("AGENT_EXTERNAL_AGENT_RUNS_PER_MINUTE", "300")
            ),
            agent_external_consumer_runs_per_minute=int(
                os.getenv("AGENT_EXTERNAL_CONSUMER_RUNS_PER_MINUTE", "30")
            ),
            object_storage_backend=os.getenv("OBJECT_STORAGE_BACKEND", "local"),
            object_storage_bucket=os.getenv("OBJECT_STORAGE_BUCKET", ""),
            object_storage_endpoint=os.getenv("OBJECT_STORAGE_ENDPOINT", ""),
            object_storage_region=os.getenv("OBJECT_STORAGE_REGION", "us-east-1"),
            object_storage_access_key=os.getenv("OBJECT_STORAGE_ACCESS_KEY", ""),
            object_storage_secret_key=os.getenv("OBJECT_STORAGE_SECRET_KEY", ""),
            opensandbox_url=os.getenv(
                "OPENSANDBOX_URL", "http://127.0.0.1:8088"
            ).rstrip("/"),
            opensandbox_api_key=os.getenv("OPENSANDBOX_API_KEY", ""),
            opensandbox_hosts=parse_hosts(os.getenv("OPENSANDBOX_HOSTS", "")),
            opensandbox_image=os.getenv(
                "OPENSANDBOX_IMAGE", "nexaflow/execution:local"
            ),
            workflow_http_domains=tuple(
                value.strip().lower()
                for value in os.getenv("WORKFLOW_HTTP_DOMAINS", "").split(",")
                if value.strip()
            ),
            opensandbox_egress_domains=tuple(
                value.strip()
                for value in os.getenv("OPENSANDBOX_EGRESS_DOMAINS", "").split(",")
                if value.strip()
            ),
            opensandbox_command_network=os.getenv(
                "OPENSANDBOX_COMMAND_NETWORK", "offline"
            ).strip().lower(),
            opensandbox_command_domains=tuple(
                value.strip().lower()
                for value in os.getenv("OPENSANDBOX_COMMAND_DOMAINS", "").split(",")
                if value.strip()
            ),
            opensandbox_max_sandboxes=int(
                os.getenv("OPENSANDBOX_MAX_SANDBOXES", "0")
            ),
            opensandbox_warm_pool_size=int(os.getenv("OPENSANDBOX_WARM_POOL_SIZE", "0")),
            opensandbox_memory_budget_mib=int(
                os.getenv("OPENSANDBOX_MEMORY_BUDGET_MIB", "0")
            ),
            opensandbox_cpu_budget=int(os.getenv("OPENSANDBOX_CPU_BUDGET", "0")),
            opensandbox_max_sandboxes_per_consumer=int(os.getenv("OPENSANDBOX_MAX_SANDBOXES_PER_CONSUMER", "2")),
            opensandbox_max_sandboxes_per_workspace=int(
                os.getenv("OPENSANDBOX_MAX_SANDBOXES_PER_WORKSPACE", "2")
            ),
            opensandbox_allow_insecure_http=os.getenv(
                "OPENSANDBOX_ALLOW_INSECURE_HTTP", ""
            ).strip().lower()
            in {"1", "true", "yes", "on"},
            artifact_sandbox_timeout_seconds=float(
                os.getenv("ARTIFACT_SANDBOX_TIMEOUT_SECONDS", "30")
            ),
            jwt_expires_minutes=int(os.getenv("JWT_EXPIRES_MINUTES", "1440")),
            refresh_token_expires_days=int(os.getenv("REFRESH_TOKEN_EXPIRES_DAYS", "30")),
            public_app_url=os.getenv("PUBLIC_APP_URL", cls.public_app_url).rstrip("/"),
            cors_origins=origins,
            db_pool_size=int(os.getenv("DB_POOL_SIZE", "10")),
            db_max_overflow=int(os.getenv("DB_MAX_OVERFLOW", "20")),
            db_pool_recycle=int(os.getenv("DB_POOL_RECYCLE", "1800")),
            environment=os.getenv("ENVIRONMENT", "development"),
            log_level=os.getenv("LOG_LEVEL", "INFO").upper(),
        )
        settings.validate(require_bootstrap=require_bootstrap)
        return settings

    def validate(self, require_bootstrap: bool = True) -> None:
        for name in (
            "run_concurrency", "run_workspace_concurrency", "run_consumer_concurrency",
            "run_queue_size", "run_workspace_queue_size", "model_concurrency", "model_global_concurrency",
        ):
            if getattr(self, name) <= 0:
                raise ValueError(f"{name} must be positive.")
        if not 1 <= self.run_queue_wait_seconds <= 86400:
            raise ValueError("Run queue wait must be between 1 and 86400 seconds.")
        if self.object_storage_backend not in {"local", "s3"}:
            raise RuntimeError("OBJECT_STORAGE_BACKEND must be local or s3.")
        if self.object_storage_backend == "s3":
            if not all((
                self.object_storage_bucket,
                self.object_storage_access_key,
                self.object_storage_secret_key,
            )):
                raise RuntimeError("S3 storage requires a bucket and explicit credentials.")
            if self.object_storage_endpoint:
                endpoint = urlsplit(self.object_storage_endpoint)
                if (endpoint.scheme not in {"http", "https"} or not endpoint.hostname
                    or endpoint.username or endpoint.password or endpoint.query or endpoint.fragment):
                    raise RuntimeError("Invalid object storage endpoint.")
                if self.environment == "production" and endpoint.scheme != "https":
                    raise RuntimeError("Production object storage requires HTTPS.")
        if self.opensandbox_hosts:
            identifiers = [host.id for host in self.opensandbox_hosts]
            origins = [host.url.rstrip("/") for host in self.opensandbox_hosts]
            if (
                len(set(identifiers)) != len(identifiers)
                or len(set(origins)) != len(origins)
                or any(not isinstance(name, str) or not re.fullmatch(r"[a-z][a-z0-9-]{0,31}", name) for name in identifiers)
                or self.opensandbox_warm_pool_size
            ):
                raise RuntimeError("Execution hosts require unique stable IDs/origins and a disabled warm pool.")
            for selected in host_settings(self):
                if not selected.opensandbox_api_key or type(selected.opensandbox_max_sandboxes) is not int or selected.opensandbox_max_sandboxes <= 0:
                    raise RuntimeError("Each execution host requires credentials and a positive capacity.")
                from dataclasses import replace

                replace(selected, opensandbox_hosts=()).validate(require_bootstrap=require_bootstrap)
        required = {
            "BOOTSTRAP_ADMIN_USERNAME": self.bootstrap_admin_username,
            "BOOTSTRAP_ADMIN_EMAIL": self.bootstrap_admin_email,
            "BOOTSTRAP_ADMIN_NAME": self.bootstrap_admin_name,
            "BOOTSTRAP_ADMIN_PASSWORD": self.bootstrap_admin_password,
        }
        missing = [key for key, value in required.items() if not value]
        if require_bootstrap and missing:
            raise RuntimeError(f"Missing initialization env values: {', '.join(missing)}.")
        # JWT_SECRET_KEY and MODEL_SECRET_KEY are not required here: the
        # application resolves them from platform_secrets at startup, using the
        # environment value only to seed a missing key.
        if not self.knowledge_storage_dir:
            raise RuntimeError("KNOWLEDGE_STORAGE_DIR must be set via environment or the .env file.")
        if not self.qdrant_url:
            raise RuntimeError("QDRANT_URL must be set via environment or the .env file.")
        if self.searxng_url:
            try:
                endpoint = urlsplit(self.searxng_url)
                if (
                    endpoint.scheme not in {"http", "https"}
                    or not endpoint.hostname
                    or endpoint.port == 0
                    or endpoint.username is not None
                    or any(c in self.searxng_url for c in "\\?#")
                    or any(ord(c) <= 32 or ord(c) == 127 for c in self.searxng_url)
                ):
                    raise ValueError
            except ValueError:
                raise RuntimeError("SEARXNG_URL must be an HTTP(S) base URL without credentials, query or fragment.") from None
            if self.environment == "production" and endpoint.scheme != "https":
                raise RuntimeError("Production web search requires HTTPS.")
        if not self.celery_broker_url:
            raise RuntimeError("CELERY_BROKER_URL must be set via environment or the .env file.")
        public_url = urlsplit(self.public_app_url)
        if public_url.scheme not in {"http", "https"} or not public_url.netloc:
            raise RuntimeError("PUBLIC_APP_URL must be an absolute HTTP(S) URL.")
        if public_url.path not in {"", "/"} or public_url.query or public_url.fragment:
            raise RuntimeError("PUBLIC_APP_URL must not include a path, query, or fragment.")
        try:
            db_password = make_url(self.database_url).password or ""
        except ArgumentError:
            db_password = ""
        for name, value in (
            ("BOOTSTRAP_ADMIN_PASSWORD", self.bootstrap_admin_password),
            ("OPENSANDBOX_API_KEY", self.opensandbox_api_key),
            ("POSTGRES_PASSWORD", db_password),
        ):
            if value.startswith(("CHANGE_ME_", "REPLACE_WITH_")) or (
                name == "BOOTSTRAP_ADMIN_PASSWORD" and value == "NexaFlow@123.."
            ):
                raise RuntimeError(f"{name} must not use a template placeholder.")
        if self.environment == "production" and public_url.scheme != "https":
            raise RuntimeError("PUBLIC_APP_URL must use HTTPS in production.")
        if self.log_level not in {"DEBUG", "INFO", "WARNING", "ERROR", "CRITICAL"}:
            raise RuntimeError(f"Invalid LOG_LEVEL: {self.log_level}.")
        if self.mcp_request_timeout_seconds <= 0:
            raise RuntimeError("MCP_REQUEST_TIMEOUT_SECONDS must be greater than zero.")
        if self.mcp_request_timeout_seconds > 300:
            raise RuntimeError("MCP_REQUEST_TIMEOUT_SECONDS must not exceed 300.")
        if self.model_request_timeout_seconds <= 0:
            raise RuntimeError("MODEL_REQUEST_TIMEOUT_SECONDS must be greater than zero.")
        if self.model_request_timeout_seconds > 300:
            raise RuntimeError("MODEL_REQUEST_TIMEOUT_SECONDS must not exceed 300.")
        if self.agent_tool_timeout_seconds <= 0:
            raise RuntimeError("AGENT_TOOL_TIMEOUT_SECONDS must be greater than zero.")
        if self.agent_tool_timeout_seconds > 300:
            raise RuntimeError("AGENT_TOOL_TIMEOUT_SECONDS must not exceed 300.")
        if self.agent_run_timeout_seconds <= 0:
            raise RuntimeError("AGENT_RUN_TIMEOUT_SECONDS must be greater than zero.")
        if self.agent_run_timeout_seconds > 1800:
            raise RuntimeError("AGENT_RUN_TIMEOUT_SECONDS must not exceed 1800.")
        if not 1 <= self.agent_max_turns <= 64:
            raise RuntimeError("AGENT_MAX_TURNS must be between 1 and 64.")
        if not 1 <= self.agent_shell_max_turns <= 64:
            raise RuntimeError("AGENT_SHELL_MAX_TURNS must be between 1 and 64.")
        if not 1 <= self.agent_shell_max_tool_calls <= 128:
            raise RuntimeError("AGENT_SHELL_MAX_TOOL_CALLS must be between 1 and 128.")
        if not 0 < self.agent_shell_run_timeout_seconds <= 1800:
            raise RuntimeError("AGENT_SHELL_RUN_TIMEOUT_SECONDS must be between 0 and 1800.")
        if not 1 <= self.agent_max_tool_calls <= 128:
            raise RuntimeError("AGENT_MAX_TOOL_CALLS must be between 1 and 128.")
        if not 1 <= self.agent_max_knowledge_calls <= self.agent_max_tool_calls:
            raise RuntimeError(
                "AGENT_MAX_KNOWLEDGE_CALLS must be between 1 and "
                "AGENT_MAX_TOOL_CALLS."
            )
        if not 1 <= self.agent_max_knowledge_rounds <= self.agent_max_turns:
            raise RuntimeError(
                "AGENT_MAX_KNOWLEDGE_ROUNDS must be between 1 and AGENT_MAX_TURNS."
            )
        if not 1 <= self.agent_max_model_tokens <= 1_000_000:
            raise RuntimeError(
                "AGENT_MAX_MODEL_TOKENS must be between 1 and 1000000."
            )
        if self.agent_executor_lease_seconds < 30:
            raise RuntimeError("AGENT_EXECUTOR_LEASE_SECONDS must be at least 30.")
        if self.agent_executor_heartbeat_seconds <= 0:
            raise RuntimeError("AGENT_EXECUTOR_HEARTBEAT_SECONDS must be greater than zero.")
        if self.agent_executor_heartbeat_seconds * 2 >= self.agent_executor_lease_seconds:
            raise RuntimeError(
                "AGENT_EXECUTOR_HEARTBEAT_SECONDS must be less than half the lease."
            )
        if not 0.1 <= self.agent_event_poll_seconds <= 5:
            raise RuntimeError("AGENT_EVENT_POLL_SECONDS must be between 0.1 and 5.")
        if self.agent_external_agent_runs_per_minute <= 0:
            raise RuntimeError(
                "AGENT_EXTERNAL_AGENT_RUNS_PER_MINUTE must be greater than zero."
            )
        if self.agent_external_consumer_runs_per_minute <= 0:
            raise RuntimeError(
                "AGENT_EXTERNAL_CONSUMER_RUNS_PER_MINUTE must be greater than zero."
            )
        from urllib.parse import urlparse

        from app.infra.execution.network import exact_domain, validate_egress_domain

        try:
            for domain in self.workflow_http_domains:
                exact_domain(domain)
        except ValueError as exc:
            raise RuntimeError("WORKFLOW_HTTP_DOMAINS requires exact public domains.") from exc

        if self.environment == "production" and not self.execution_enabled:
            raise RuntimeError(
                "Production requires OPENSANDBOX_URL and OPENSANDBOX_API_KEY "
                "or authenticated OPENSANDBOX_HOSTS."
            )
        if self.opensandbox_url or (
            self.opensandbox_api_key and not self.opensandbox_hosts
        ):
            endpoint = urlparse(self.opensandbox_url)
            try:
                endpoint_port = endpoint.port
            except ValueError as exc:
                raise RuntimeError("OPENSANDBOX_URL contains an invalid port.") from exc
            if (
                endpoint.scheme not in {"http", "https"}
                or not endpoint.hostname
                or endpoint.username
                or endpoint.password
                or endpoint.query
                or endpoint.fragment
                or endpoint.path not in {"", "/"}
                or endpoint_port == 0
            ):
                raise RuntimeError(
                    "OPENSANDBOX_URL must be a trusted HTTP(S) control-plane origin."
                )
        else:
            endpoint = urlparse("")
        if self.opensandbox_api_key or self.opensandbox_hosts:
            if len(self.opensandbox_image) > 512 or any(c.isspace() for c in self.opensandbox_image):
                raise RuntimeError("Invalid OPENSANDBOX_IMAGE.")
            if self.environment == "production" and not re.fullmatch(
                r"[^\s]+@sha256:[a-f0-9]{64}", self.opensandbox_image
            ):
                raise RuntimeError("OPENSANDBOX_IMAGE must use an immutable sha256 digest in production.")
        try:
            for domain in self.opensandbox_egress_domains:
                if validate_egress_domain(domain) != domain:
                    raise ValueError("Deployment egress domains must be lowercase.")
        except ValueError as exc:
            raise RuntimeError(
                "OPENSANDBOX_EGRESS_DOMAINS must contain domain names, not URLs or IP ranges."
            ) from exc
        if self.opensandbox_command_network not in {"offline", "allowlist", "public"}:
            raise RuntimeError("Invalid OPENSANDBOX_COMMAND_NETWORK.")
        if self.opensandbox_command_network == "allowlist" and not self.opensandbox_command_domains:
            raise RuntimeError("An allowlist requires OPENSANDBOX_COMMAND_DOMAINS.")
        try:
            for domain in self.opensandbox_command_domains:
                if domain.startswith("*.") or validate_egress_domain(domain) != domain:
                    raise ValueError
        except ValueError as exc:
            raise RuntimeError("OPENSANDBOX_COMMAND_DOMAINS requires exact public domains.") from exc
        if self.opensandbox_max_sandboxes < 0:
            raise RuntimeError("OPENSANDBOX_MAX_SANDBOXES must not be negative.")
        if self.opensandbox_memory_budget_mib < 0 or self.opensandbox_cpu_budget < 0:
            raise RuntimeError(
                "OpenSandbox memory and CPU budgets must not be negative."
            )
        if self.opensandbox_warm_pool_size < 0 or (self.opensandbox_max_sandboxes and self.opensandbox_warm_pool_size >= self.opensandbox_max_sandboxes):
            raise RuntimeError("OPENSANDBOX_WARM_POOL_SIZE must be nonnegative and leave capacity for active sandboxes.")
        if self.opensandbox_warm_pool_size and not self.opensandbox_max_sandboxes:
            raise RuntimeError(
                "OPENSANDBOX_WARM_POOL_SIZE requires OPENSANDBOX_MAX_SANDBOXES: a warm pool "
                "without a host limit bypasses capacity accounting entirely."
            )
        if not 1 <= self.opensandbox_max_sandboxes_per_consumer <= 2:
            raise RuntimeError("OPENSANDBOX_MAX_SANDBOXES_PER_CONSUMER must be between 1 and 2.")
        if not 1 <= self.opensandbox_max_sandboxes_per_workspace <= 8:
            raise RuntimeError(
                "OPENSANDBOX_MAX_SANDBOXES_PER_WORKSPACE must be between 1 and 8."
            )
        if self.environment == "production" and self.opensandbox_api_key:
            # An unbounded host limit lets one burst of Runs exhaust the
            # execution host, which fails every tenant at once.
            if self.opensandbox_max_sandboxes <= 0:
                raise RuntimeError(
                    "OPENSANDBOX_MAX_SANDBOXES must be a positive host limit in production."
                )
            if endpoint.scheme != "https" and not self.opensandbox_allow_insecure_http:
                raise RuntimeError(
                    "OPENSANDBOX_URL must use https in production: the control-plane key "
                    "is sent on every request. Set OPENSANDBOX_ALLOW_INSECURE_HTTP=1 only "
                    "for a loopback control plane."
                )
        if not 0.1 <= self.artifact_sandbox_timeout_seconds <= 300:
            raise RuntimeError(
                "ARTIFACT_SANDBOX_TIMEOUT_SECONDS must be between 0.1 and 300."
            )
        if "*" in self.cors_origins:
            raise RuntimeError("CORS_ORIGINS must not include '*'.")
        if self.db_pool_size < 1:
            raise RuntimeError("DB_POOL_SIZE must be at least 1.")
        if self.db_max_overflow < 0:
            raise RuntimeError("DB_MAX_OVERFLOW must not be negative.")
        if self.db_pool_recycle < 0:
            raise RuntimeError("DB_POOL_RECYCLE must not be negative.")
        if self.jwt_expires_minutes <= 0:
            raise RuntimeError("JWT_EXPIRES_MINUTES must be greater than zero.")
        if self.refresh_token_expires_days <= 0:
            raise RuntimeError("REFRESH_TOKEN_EXPIRES_DAYS must be greater than zero.")
