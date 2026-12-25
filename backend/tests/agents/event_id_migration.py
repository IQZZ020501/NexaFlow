"""Run event ID migration checks, with optional isolated PostgreSQL coverage."""

import os
import unittest
from pathlib import Path

import sqlalchemy as sa
from alembic.migration import MigrationContext
from alembic.operations import Operations
from alembic.util import load_python_file
from sqlalchemy.dialects import postgresql
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine

from app.domain.agents.models import AgentRunEvent
from app.infra.db.repositories.runs.events import list_agent_run_events
from app.infra.db.repositories.runs.session_inputs import pending_session_inputs

INT_MAX = 2**31 - 1
migration = load_python_file(
    Path(__file__).parents[2] / "alembic/versions",
    "202612250004_agent_run_event_bigint.py",
)


class EventCursorTests(unittest.IsolatedAsyncioTestCase):
    async def test_resume_and_consume_across_integer_boundary(self):
        engine = create_async_engine("sqlite+aiosqlite://")
        self.addAsyncCleanup(engine.dispose)
        async with engine.begin() as conn:
            await conn.run_sync(AgentRunEvent.__table__.create)
        async with AsyncSession(engine) as db:
            insert = AgentRunEvent.__table__.insert().values(
                workspace_id="ws", run_id="run", event={"type": "session_input"}
            )
            await db.execute(insert.values(id=INT_MAX))
            await db.execute(insert)
            rows = await list_agent_run_events(db, "run", after=INT_MAX)
            self.assertEqual([row.id for row in rows], [INT_MAX + 1])
            pending = await pending_session_inputs(db, "run", [INT_MAX])
            self.assertEqual([item["id"] for item in pending], [INT_MAX + 1])
            self.assertFalse(
                await pending_session_inputs(db, "run", [INT_MAX, INT_MAX + 1])
            )


class EventIdMigrationTests(unittest.TestCase):
    def test_postgresql_model_uses_bigserial(self):
        ddl = sa.schema.CreateTable(AgentRunEvent.__table__)
        self.assertIn("id BIGSERIAL", str(ddl.compile(dialect=postgresql.dialect())))

    def test_sqlite_keeps_integer_rowid(self):
        engine = sa.create_engine("sqlite://")
        self.addCleanup(engine.dispose)
        with engine.begin() as db, Operations.context(MigrationContext.configure(db)):
            events = AgentRunEvent.__table__
            events.create(db)
            insert = events.insert().values(workspace_id="ws", run_id="run", event={})
            db.execute(insert.values(id=INT_MAX))
            migration.upgrade()
            self.assertEqual(db.execute(insert).inserted_primary_key[0], INT_MAX + 1)
            migration.downgrade()
            self.assertEqual(db.execute(insert).inserted_primary_key[0], INT_MAX + 2)
            ids = db.scalars(sa.select(events.c.id).order_by(events.c.id)).all()
            self.assertEqual(ids, [INT_MAX, INT_MAX + 1, INT_MAX + 2])

    def test_postgresql_preserves_ids_and_sequence(self):
        url = os.environ.get("NEXAFLOW_TEST_DATABASE_URL", "")
        if not url.startswith("postgresql+psycopg://"):
            self.skipTest("Requires an isolated PostgreSQL test database")
        engine = sa.create_engine(url)
        self.addCleanup(engine.dispose)
        with engine.begin() as db, Operations.context(MigrationContext.configure(db)):
            db.exec_driver_sql("SET LOCAL search_path = pg_temp")
            db.exec_driver_sql(
                "CREATE TEMP TABLE agent_run_events (id SERIAL PRIMARY KEY) ON COMMIT DROP"
            )
            insert = sa.text("INSERT INTO agent_run_events DEFAULT VALUES RETURNING id")
            types = sa.text(
                "SELECT pg_typeof(id)::text, seqtypid::regtype::text "
                "FROM agent_run_events, pg_sequence "
                "WHERE seqrelid = pg_get_serial_sequence('agent_run_events', 'id')::regclass "
                "LIMIT 1"
            )
            db.exec_driver_sql("INSERT INTO agent_run_events (id) VALUES (7)")
            migration.upgrade()
            self.assertEqual(db.execute(types).one(), ("bigint", "bigint"))
            self.assertEqual(db.scalar(insert), 8)
            migration.downgrade()
            self.assertEqual(db.execute(types).one(), ("integer", "integer"))
            self.assertEqual(db.scalar(insert), 9)
            db.exec_driver_sql(
                "ALTER SEQUENCE agent_run_events_id_seq RESTART WITH 2147483647"
            )
            migration.upgrade()
            self.assertEqual(db.scalar(insert), INT_MAX)
            self.assertEqual(db.scalar(insert), INT_MAX + 1)
            ids = db.scalars(sa.text("SELECT id FROM agent_run_events ORDER BY id"))
            self.assertEqual(ids.all(), [7, 8, 9, INT_MAX, INT_MAX + 1])
            with self.assertRaises(RuntimeError):
                migration.downgrade()
            db.exec_driver_sql("DELETE FROM agent_run_events")
            with self.assertRaises(RuntimeError):
                migration.downgrade()
            self.assertEqual(db.scalar(insert), INT_MAX + 2)


if __name__ == "__main__":
    unittest.main()
