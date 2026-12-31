"""Backend-controlled argv and single-purpose, ephemeral integration guests."""

import asyncio
import logging
import re
from dataclasses import replace
from uuid import uuid4

from app.adapters.integrations import (
    dida_cli,
    feishu_cli,
    github_cli,
    notion_cli,
    tencent_cli,
)
from app.infra.observability.logger import get_logger, log_event
from app.ports.execution import (
    ExecutionBusy,
    ExecutionError,
    ExecutionNetworkDenied,
    ExecutionNotStarted,
    ExecutionScope,
    build_execution_platform,
    execution_scope,
)
from app.ports.integrations import (
    CLI_BUSY,
    CLI_DOMAINS,
    CLI_INSTALL_ERRORS,
    CLI_INSTALL_FAILED,
    CLI_REQUIRED,
    CLI_UNAVAILABLE,
    CLI_VERSIONS,
    IntegrationProviderError,
    install_progress,
    report_install_stage,
)
from app.ports.tools import ToolAdapterBusy

_FAILED = "Integration CLI execution failed."
_INVOCATION_ERRORS = {
    "permission": "Integration permission denied. Check application permissions and resource access.",
    "parameters": "The integration rejected the request parameters. Check the operation schema.",
    "rate_limit": "Integration rate limit reached. Try again later.",
    "network": "Integration service could not be reached.",
    "timeout": "Integration operation timed out.",
    "invalid_response": "The integration returned an invalid response.",
    "output_limit": "Integration output exceeds 2 MiB. Narrow the search or select a subfolder.",
    "provider": "The integration platform rejected the request.",
}
logger = get_logger(__name__)


def _invocation_error(provider, response, write):
    # Treat guest diagnostics as untrusted, even from a verified CLI bundle.
    unauthorized = response.get("unauthorized") is True
    started = response.get("started") is not False
    failure = response.get("failure")
    code = response.get("provider_code")
    if type(code) is not int or not 0 < code < 1_000_000_000:
        code = None
    if unauthorized:
        message = "Integration authorization expired. Please install again."
    elif provider == "tencent_meeting" and code == 500246:
        message = (
            "Tencent Meeting CLI call quota exhausted. "
            "Do not retry until quota is available."
        )
    elif provider == "feishu" and code in (99991676, 99991679):
        message = (
            "Feishu user permission is missing. Ask the integration owner to "
            "reauthorize Feishu under Tools > Integrations."
        )
    elif provider == "feishu" and code == 99991672:
        message = "The Feishu app lacks the required permission. Contact the app administrator."
    elif isinstance(failure, str) and failure in _INVOCATION_ERRORS:
        message = _INVOCATION_ERRORS[failure]
    elif not started:
        message = (
            "The integration CLI could not start. Update tools and check the sandbox."
        )
    else:
        message = _FAILED
    if code is not None:
        message += f" (code {code})"
    return IntegrationProviderError(
        message, uncertain=write and started, unauthorized=unauthorized
    )


def _install_error(provider, stage):
    # Never interpolate SDK errors, guest output or signed download URLs.
    if not isinstance(stage, str) or stage not in CLI_INSTALL_ERRORS:
        stage = "unknown"
    log_event(
        logger,
        logging.WARNING,
        "Integration CLI installation failed.",
        provider=provider,
        stage=stage,
    )
    return IntegrationProviderError(CLI_INSTALL_ERRORS.get(stage, CLI_INSTALL_FAILED))


def network_domains(job):
    """Fixed service endpoints, never taken from tool arguments or shell grants."""
    provider, action = job.get("provider"), job.get("action")
    if (
        "credentials" in job
        or provider not in CLI_VERSIONS
        or job.get("version") != CLI_VERSIONS[provider]
    ):
        raise ExecutionNotStarted(CLI_UNAVAILABLE)
    if (
        action not in {"install", "login", "invoke"}
        or action not in CLI_DOMAINS[provider]
    ):
        raise ExecutionNotStarted(CLI_UNAVAILABLE)
    if action == "invoke" and provider == "feishu" and job.get("brand") == "lark":
        action = "invoke_lark"
    return list(CLI_DOMAINS[provider][action])


async def _execute(
    settings, scope, provider, action, timeout, *, write=False, **options
):
    if not settings.execution_enabled:
        raise IntegrationProviderError(CLI_REQUIRED)
    timeout = min(timeout, 330 if action == "login" else 90)
    if timeout < 1:
        raise IntegrationProviderError("Integration operation timed out.")
    request = {
        "integration_cli": {
            "provider": provider,
            "version": CLI_VERSIONS[provider],
            "action": action,
            **options,
        },
        "limits": {"timeout_ms": int(timeout * 1000)},
    }
    # A Run's ordinary Bash guest, imported files and log handler are never
    # used for credentials. Keep the tool ledger's dispatch evidence.
    token = execution_scope.set(scope)
    try:
        platform = build_execution_platform(settings)
        # Only wait on confirmed pre-dispatch contention during interactive
        # installation. Login still has its own 40 s challenge deadline.
        waits = (
            {"install": 24, "login": 3}.get(action, 0) if install_progress.get() else 0
        )
        while True:
            try:
                return await platform.execute(
                    request, timeout_seconds=timeout, max_output_bytes=3 * 1024 * 1024
                )
            except ExecutionBusy:
                if not waits:
                    raise
                report_install_stage("waiting")
                waits -= 1
                await asyncio.sleep(5)
    except ExecutionBusy as exc:
        if action == "invoke":
            raise ToolAdapterBusy(CLI_BUSY) from exc
        raise IntegrationProviderError(CLI_BUSY) from exc
    except ExecutionError as exc:
        if action == "install":
            if isinstance(exc, ExecutionNetworkDenied):
                raise _install_error(provider, "policy") from exc
            if isinstance(exc, ExecutionNotStarted):
                raise _install_error(provider, "startup") from exc
            raise _install_error(provider, "unknown") from exc
        if isinstance(exc, ExecutionNotStarted):
            raise IntegrationProviderError(CLI_UNAVAILABLE) from exc
        raise IntegrationProviderError(
            "The integration sandbox did not return a result.", uncertain=write
        ) from exc
    finally:
        execution_scope.reset(token)


async def install(provider, workspace_id, settings):
    result = await _execute(
        settings, ExecutionScope(workspace_id, str(uuid4())), provider, "install", 85
    )
    if result.get("ok") is not True:
        raise _install_error(provider, result.get("install_error"))


async def login(provider, workspace_id, settings, on_login):
    scope = ExecutionScope(workspace_id, str(uuid4()), on_cli_login=on_login)
    result = await _execute(settings, scope, provider, "login", 325)
    if result.get("ok") is True:
        if provider in {"github", "notion"}:
            token = result.get("access_token")
            if isinstance(token, str) and re.fullmatch(
                r"[A-Za-z0-9_.-]{1,8000}", token
            ):
                return {"access_token": token}
        elif provider == "tencent_meeting" and result.get("profile"):
            return {"profile": result["profile"]}
    raise IntegrationProviderError(
        "Integration authorization failed. Please authorize again."
    )


def _isolated_scope(scope, provider, argv, output, grant, check_connection):
    """One delivery, bound to this invocation and the exact prepared command."""
    expected = {
        "provider": provider,
        "version": CLI_VERSIONS[provider],
        "action": "invoke",
        "argv": list(argv),
        "output": output,
    }
    if provider == "feishu":
        expected["brand"] = grant["brand"]
    used = False

    async def deliver(job):
        nonlocal used
        if (
            used
            or execution_scope.get() is not isolated
            or not job.get("digest")
            or {k: v for k, v in job.items() if k != "digest"} != expected
        ):
            raise ExecutionNotStarted(CLI_UNAVAILABLE)
        used = True
        await check_connection()
        return grant

    isolated = replace(
        scope,
        run_id=None,
        worker_task_id=None,
        on_log=None,
        on_cli_login=None,
        deliver_cli_credentials=deliver,
    )
    return isolated


async def invoke(
    provider,
    operation,
    arguments,
    credentials,
    request_id,
    settings,
    timeout,
    write,
    *,
    check_connection,
):
    output = "json"
    if provider == "feishu":
        argv = await asyncio.to_thread(
            feishu_cli.prepare, operation, arguments, request_id
        )
        if isinstance(argv, dict):
            return argv
        grant = {k: credentials[k] for k in ("brand", "client_id", "access_token")}
    elif provider == "dida":
        (argv,) = dida_cli.commands(operation, arguments)
        grant = {"access_token": credentials["access_token"]}
        if operation in dida_cli.TEXT_OPERATIONS:
            output = "empty"
        elif operation == "complete_tasks":
            output = "batch"
    elif provider == "tencent_meeting":
        (argv,) = tencent_cli.commands(operation, arguments)
        grant = {"profile": credentials["profile"]}
    elif provider in {"github", "notion"}:
        client = github_cli if provider == "github" else notion_cli
        (argv,) = client.commands(operation, arguments)
        grant = {"access_token": credentials["access_token"]}
    else:
        raise IntegrationProviderError("Unsupported integration provider.")
    scope = execution_scope.get()
    if not scope or any(
        len(value.encode()) >= 131072 or "\0" in value for value in argv
    ):
        raise IntegrationProviderError("Invalid integration operation arguments.")
    isolated = _isolated_scope(scope, provider, argv, output, grant, check_connection)
    response = await _execute(
        settings,
        isolated,
        provider,
        "invoke",
        timeout,
        write=write,
        argv=argv,
        output=output,
        **({"brand": grant["brand"]} if provider == "feishu" else {}),
    )
    if provider == "tencent_meeting" and response.get("profile"):
        credentials["profile"] = response["profile"]
    if response.get("ok") is not True or "payload" not in response:
        raise _invocation_error(provider, response, write)
    return response["payload"]
