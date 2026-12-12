"""Persist queue admission with the Run, before any delivery is published."""

from fastapi import HTTPException

from app.domain.applications.admission import RunQueueFull
from app.infra.config.admission import admission_limits
from app.infra.config.settings import Settings
from app.infra.db.repositories.agents import repository
from app.infra.db.repositories.runs.admission import prepare_queue


async def persist_queued_run(db, run, settings):
    settings = settings or Settings.from_env(require_bootstrap=False)
    try:
        await prepare_queue(db, run, admission_limits(settings))
    except RunQueueFull as exc:
        raise HTTPException(429, str(exc), headers={"Retry-After": "5"}) from exc
    return await repository.create_agent_run(db, run)


__all__ = ["persist_queued_run"]
