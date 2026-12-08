"""SQL expressions shared by workspace and per-agent usage analytics."""

from sqlalchemy import Integer, Numeric, String, and_, case, cast, extract, func
from sqlalchemy.ext.asyncio import AsyncSession

from app.entities.defaults import APP_TIMEZONE_NAME


def local_timestamp(db: AsyncSession, column):
    if db.get_bind().dialect.name == "sqlite":
        return func.datetime(func.substr(column, 1, 19), "+8 hours")
    return func.timezone(APP_TIMEZONE_NAME, column)


def elapsed_milliseconds(db: AsyncSession, start, finish):
    if db.get_bind().dialect.name == "sqlite":
        def epoch_milliseconds(column):
            seconds = cast(func.strftime("%s", func.substr(column, 1, 19)), Integer)
            microseconds = cast(func.substr(column, 21, 6), Integer)
            return seconds * 1000 + microseconds / 1000.0

        return epoch_milliseconds(finish) - epoch_milliseconds(start)
    return extract("epoch", finish - start) * 1000


def usage_count(db: AsyncSession, usage, key: str, *, monitoring: bool = False):
    """Read legacy JSON counters with the coercion rules of each report."""
    if db.get_bind().dialect.name == "sqlite":
        path = f"$.{key}"
        value = func.json_extract(usage, path)
        kind = func.json_type(usage, path)
        if monitoring:
            return case(
                (kind == "true", 1),
                (and_(kind == "integer", value > 0), value),
                else_=0,
            )
        text_value = func.trim(value, " \t\n\r\v\f")
        return case(
            (and_(kind == "integer", value >= 0), value),
            (and_(kind == "real", value >= 0, value == cast(value, Integer)), value),
            (
                and_(kind == "text", text_value != "", ~text_value.op("GLOB")("*[^0-9]*")),
                cast(text_value, Integer),
            ),
            else_=0,
        )

    value = func.json_extract_path_text(usage, key, type_=String)
    kind = func.json_typeof(func.json_extract_path(usage, key))
    if monitoring:
        return case(
            (and_(kind == "boolean", value == "true"), 1),
            (and_(kind == "number", value.op("~")("^[0-9]+$")), cast(value, Numeric)),
            else_=0,
        )
    number = case((kind == "number", cast(value, Numeric)), else_=0)
    text_value = func.btrim(value, " \t\n\r\v\f")
    return case(
        (and_(kind == "number", number >= 0, number == func.trunc(number)), number),
        (and_(kind == "string", text_value.op("~")("^[0-9]+$")), cast(text_value, Numeric)),
        else_=0,
    )
