"""Authorized conversation outputs for a Run-private workspace."""

from app.domain.artifacts.services import MAX_ARTIFACT_BYTES, artifact_workspace_path
from app.entities.runs import AgentRun
from app.infra.db.repositories.artifacts import repository
from app.infra.db.session import get_session_factory
from app.ports.execution import ExecutionError, WorkspaceImport


async def conversation_imports(run: AgentRun) -> list[WorkspaceImport]:
    async with get_session_factory()() as db:
        files = await repository.list_conversation_files(db, run)
    for _, path, size in files:
        artifact_workspace_path(path)
        if not 0 < size <= MAX_ARTIFACT_BYTES:
            raise ExecutionError("Conversation file exceeds its size limit.")

    async def load(ids: list[str]) -> dict[str, bytes]:
        async with get_session_factory()() as db:
            return await repository.conversation_file_contents(db, run, ids)

    return [WorkspaceImport(files, load)] if files else []


__all__ = ["conversation_imports"]
