from __future__ import annotations

import argparse
import os
import subprocess
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

SUITES = (
    "knowledge.unit",
    "agents.unit",
    "agents.event_id_migration",
    "agents.harness",
    "agents.harness_efficiency",
    "agents.chat",
    "agents.replay",
    "agents.admission",
    "agents.extensions",
    "agents.reliability",
    "agents.interactive",
    "agents.personal_integrations",
    "agents.mcp_calls",
    "agents.result_recovery",
    "agents.subagents",
    "agent_skills.unit",
    "agent_skills.api",
    "automations.unit",
    "automations.api",
    "automations.reliability",
    "automations.migration",
    "notifications.unit",
    "execution.unit",
    "execution.optional_sandbox",
    "execution.cli_cache",
    "execution.probe_unit",
    "execution.sessions",
    "execution.wakeup",
    "governance.tokens",
    "governance.tokens_api",
    "tools.shell_unit",
    "artifacts.conversations",
    "artifacts.quality",
    "projects.api",
    "projects.runtime",
    "projects.chat",
    "projects.migration",
    "memories.unit",
    "memories.api",
    "memories.migration",
    "agents.evaluation",
    "agents.evaluation_files",
    "tools.unit",
    "workflows.unit",
    "models.unit",
    "models.access",
    "models.migration",
    "platform.unit",
    "infra.unit",
    "infra.blocking_io",
    "infra.duplicate_indexes",
    "infra.logger",
    "infra.timezone",
    "infra.mcp_transports",
    "infra.object_storage",
    "infra.object_storage_api",
    "infra.infra_unit_coverage",
    "infra.architecture",
    "infra.architecture_analyzer",
    "tools.oauth",
    "tools.remote_tasks",
    "identity.smtp",
    "identity.email",
    "identity.identity",
    "identity.bootstrap_migration",
    "identity.enterprise_identity",
    "platform.system_governance",
    "platform.workspaces",
    "platform.teams",
    "platform.resource_folders",
    "platform.workspace_admin_coverage",
    "knowledge.knowledge",
    "knowledge.organization",
    "knowledge.move",
    "knowledge.batch_indexing",
    "knowledge.pagination",
    "knowledge.graph_removal",
    "knowledge.knowledge_domain_coverage",
    "knowledge.knowledge_api_coverage",
    "models.llm",
    "models.network",
    "agents.agents",
    "agents.agent_access",
    "agents.chat_completions",
    "agents.openai_files",
    "agents.api_memory",
    "agents.responses",
    "agents.openai_streaming",
    "agents.response_approvals",
    "agents.transfer",
    "agents.embed_settings",
    "agents.embed_runtime",
    "agents.agent_services_coverage",
    "agents.agent_runtime_coverage",
    "agents.coverage_gaps",
    "automations.coverage_gaps",
    "infra.coverage_gaps",
    "tools.coverage_gaps",
    "workflows.workflows",
    "workflows.capabilities",
    "workflows.control_flow",
    "workflows.workflow_run_coverage",
    "workflows.workflow_node_coverage",
    "tools.tools",
    "tools.cli",
    "tools.integrations",
    "tools.integration_providers",
    "tools.catalog_upgrade",
    "tools.guide_migration",
    "tools.image_transport",
    "tools.lifecycle",
    "tools.mcp_approval_upgrade",
    "tools.personal",
    "tools.web_search",
    "tools.dida",
    "tools.dida_cli",
    "tools.weixin",
    "tools.feishu",
    "tools.feishu_chat",
    "tools.feishu_cli",
    "tools.github",
    "tools.notion",
    "tools.mailbox",
    "tools.mailbox_transport",
    "tools.tencent_meeting",
    "tools.tencent_cli",
    "tools.retirement",
    "smoke.test_main",
)
COMMAND_TIMEOUT_SECONDS = 30 * 60


def _run_suite(suite: str, run_id: int) -> tuple[str, int, Path]:
    log_path = Path(tempfile.gettempdir()) / f"nexaflow-coverage-{run_id}-{suite}.log"
    environment = os.environ.copy()
    environment["COVERAGE_RUN_ID"] = str(run_id)
    environment["KNOWLEDGE_STORAGE_DIR"] = str(
        Path(tempfile.gettempdir()) / f"app-test-knowledge-storage-{suite}"
    )
    with log_path.open("wb") as log:
        try:
            result = subprocess.run(
                [
                    sys.executable,
                    "-m",
                    "coverage",
                    "run",
                    "--concurrency=thread,greenlet",
                    "--source=app",
                    f"--data-file=.coverage.{suite}",
                    "-m",
                    f"tests.{suite}",
                ],
                stdout=log,
                stderr=subprocess.STDOUT,
                env=environment,
                check=False,
                timeout=COMMAND_TIMEOUT_SECONDS,
            )
        except subprocess.TimeoutExpired:
            log.write(
                f"{suite} timed out after {COMMAND_TIMEOUT_SECONDS} seconds\n".encode()
            )
            return suite, 124, log_path
    return suite, result.returncode, log_path


def _run_suites(jobs: int) -> bool:
    run_id = os.getpid()
    passed = True
    # ponytail: four workers avoid local service starvation; tune after measuring CI.
    with ThreadPoolExecutor(max_workers=jobs) as executor:
        futures = [executor.submit(_run_suite, suite, run_id) for suite in SUITES]
        for future in as_completed(futures):
            suite, returncode, log_path = future.result()
            if returncode == 0:
                print(f"{suite} tests passed", flush=True)
            else:
                passed = False
                sys.stderr.write(log_path.read_text(errors="replace"))
            log_path.unlink(missing_ok=True)
    return passed


def _coverage_files() -> list[str]:
    return [str(path) for path in sorted(Path.cwd().glob(".coverage.*"))]


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--report-only", action="store_true")
    args = parser.parse_args()

    os.chdir(Path(__file__).resolve().parents[1])
    if not args.report_only:
        Path(".coverage").unlink(missing_ok=True)
        for path in Path.cwd().glob(".coverage.*"):
            path.unlink()
        try:
            jobs = max(1, int(os.environ.get("COVERAGE_JOBS", "4")))
        except ValueError:
            parser.error("COVERAGE_JOBS must be an integer")
        if not _run_suites(jobs):
            print("one or more suites failed", file=sys.stderr)
            return 1

    files = _coverage_files()
    try:
        if files:
            subprocess.run(
                [sys.executable, "-m", "coverage", "combine", *files],
                check=True,
                timeout=COMMAND_TIMEOUT_SECONDS,
            )
        elif not Path(".coverage").exists():
            print("no coverage data found", file=sys.stderr)
            return 1
        return subprocess.run(
            [sys.executable, "-m", "coverage", "report", "--precision=2", "--fail-under=97", "-m"],
            check=False,
            timeout=COMMAND_TIMEOUT_SECONDS,
        ).returncode
    except subprocess.TimeoutExpired:
        print(
            f"coverage command timed out after {COMMAND_TIMEOUT_SECONDS} seconds",
            file=sys.stderr,
        )
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
