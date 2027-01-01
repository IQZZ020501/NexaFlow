"""SQL expressions for reading Run events and checkpoints."""

from sqlalchemy import JSON, Text, case, cast, func
from sqlalchemy.ext.asyncio import AsyncSession


def projectable_json(db: AsyncSession, column):
    """Make PostgreSQL field lookups safe without rewriting the stored payload."""
    if db.get_bind().dialect.name != "postgresql":
        return column

    # PostgreSQL accepts NUL in json but decodes the entire document on ->/->>.
    # Re-encode escaped backslashes first so a literal \u0000 stays literal.
    raw = cast(column, Text)
    escaped = func.replace(raw, r"\\", r"\u005c")
    return case(
        (
            func.strpos(raw, r"\u0000") > 0,
            cast(func.replace(escaped, r"\u0000", r"\ufffd"), JSON),
        ),
        else_=column,
    )
