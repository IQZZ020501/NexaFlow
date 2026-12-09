"""Conservative environment demand for a frozen capability catalog."""

from app.infra.execution.profile import sandbox_resource_profile


async def sandbox_requirements(db, tools, skills, legacy_mcp=()):
    return {
        "schema_version": 1,
        "profiles": [sandbox_resource_profile(tools, skills)],
    }
