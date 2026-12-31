"""Personal account authorization and versioned, isolated CLI operations."""

from collections.abc import Callable
from contextvars import ContextVar
from typing import Literal

InstallStage = Literal[
    "waiting", "sandbox", "cache", "download", "verify", "save", "authorization"
]
# Request-local hints only. Never forward a command, guest output or account data.
install_progress: ContextVar[Callable[[InstallStage], None] | None] = ContextVar(
    "install_progress", default=None
)


def report_install_stage(stage: InstallStage) -> None:
    if report := install_progress.get():
        report(stage)


CLI_VERSIONS = {
    "dida": "0.1.16",
    "feishu": "1.0.101",
    "tencent_meeting": "1.1.5",
    "github": "2.108.0",
    "notion": "0.23.38",
}
CLI_DOMAINS: dict[str, dict[str, tuple[str, ...]]] = {
    "dida": {
        "install": ("registry.npmjs.org",),
        "invoke": ("api.dida365.com",),
    },
    "feishu": {
        "install": ("github.com", "release-assets.githubusercontent.com"),
        "invoke": ("open.feishu.cn",),
        "invoke_lark": ("open.larksuite.com",),
    },
    "tencent_meeting": {
        "install": ("registry.npmjs.org",),
        "login": ("work.medialab.qq.com",),
        "invoke": ("work.medialab.qq.com", "api.meeting.qq.com"),
    },
    "github": {
        "install": ("github.com", "release-assets.githubusercontent.com"),
        "login": ("github.com", "api.github.com"),
        "invoke": ("api.github.com",),
    },
    "notion": {
        "install": ("registry.npmjs.org",),
        "login": ("app.notion.com",),
        "invoke": ("api.notion.com",),
    },
}
CLI_REQUIRED = "OpenSandbox is required to install and run integration CLIs."
CLI_UNAVAILABLE = (
    "Integration CLI is unavailable. Check the sandbox configuration and update tools."
)
CLI_INSTALL_FAILED = "Integration CLI installation failed. Check the sandbox image and network configuration."
CLI_INSTALL_ERRORS = {
    "startup": "Could not start the integration installer. Check OpenSandbox and the execution image.",
    "policy": "The sandbox network policy blocks the integration download.",
    "download": "Could not download the integration CLI. Check sandbox connectivity and retry.",
    "verification": "Integration CLI verification failed. Check the package and execution image.",
    "cache": "Could not read or save the integration CLI cache. Check shared storage.",
}
CLI_BUSY = "Integration CLI is busy. Please try again later."


class IntegrationProviderError(RuntimeError):
    def __init__(self, message, *, uncertain=False, unauthorized=False, reason=None):
        super().__init__(message)
        self.uncertain = uncertain
        self.unauthorized = unauthorized
        self.reason = reason


def authorization_url(provider, client_id, redirect_uri, state, verifier, scopes):
    from app.adapters.integrations.client import authorization_url as build

    return build(provider, client_id, redirect_uri, state, verifier, scopes)


async def register_public_client(provider, redirect_uri, scopes):
    from app.adapters.integrations.client import register_public_client as register

    return await register(provider, redirect_uri, scopes)


async def exchange_tokens(provider, client_id, client_secret, **values):
    from app.adapters.integrations.client import exchange_tokens as exchange

    return await exchange(provider, client_id, client_secret, **values)


async def install_cli(provider, workspace_id, settings):
    from app.adapters.integrations.cli import install

    await install(provider, workspace_id, settings)


async def login_cli(provider, workspace_id, settings, on_login):
    from app.adapters.integrations.cli import login

    return await login(provider, workspace_id, settings, on_login)


async def feishu_authorization(action, credentials):
    from app.adapters.integrations.client import feishu_authorization as request

    return await request(action, credentials)


async def verify_mailbox(account):
    from app.adapters.integrations.mailbox import verify

    await verify(account)


async def call_mailbox(account, operation, arguments):
    from app.adapters.integrations.mailbox import execute

    return await execute(account, operation, arguments)


async def call_integration(
    provider,
    operation,
    arguments,
    credentials,
    request_id,
    *,
    settings,
    timeout,
    write,
    check_connection,
):
    from app.adapters.integrations.cli import invoke

    return await invoke(
        provider,
        operation,
        arguments,
        credentials,
        request_id,
        settings,
        timeout,
        write,
        check_connection=check_connection,
    )
