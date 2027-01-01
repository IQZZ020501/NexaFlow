"""Run event storage and cursor checks, with optional isolated PostgreSQL coverage."""

import os
import unittest
from pathlib import Path

import sqlalchemy as sa
from alembic.migration import MigrationContext
from alembic.operations import Operations
from alembic.util import load_python_file
from sqlalchemy.dialects import postgresql
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine

from app.domain.agents.models import AgentRun as RunRow
from app.domain.agents.models import AgentRunEvent, AgentRunSnapshot, AgentRunState
from app.entities.defaults import utc_now
from app.entities.runs import AgentRun
from app.infra.db.repositories.agents import repository as runs
from app.infra.db.repositories.runs.events import (
    append_agent_run_event,
    list_agent_run_events,
)
from app.infra.db.repositories.runs.responses import continuation
from app.infra.db.repositories.runs.session_inputs import (
    enqueue_session_input,
    pending_session_inputs,
)

INT_MAX = 2**31 - 1
migration = load_python_file(
    Path(__file__).parents[2] / "alembic/versions",
    "202612250004_agent_run_event_bigint.py",
)


class EventCursorTests(unittest.IsolatedAsyncioTestCase):
    async def test_postgresql_tool_nul_does_not_break_run_or_follow_ups(self):
        url = os.environ.get("NEXAFLOW_TEST_DATABASE_URL", "")
        if not url.startswith("postgresql+psycopg://"):
            self.skipTest("Requires an isolated PostgreSQL test database")
        engine = create_async_engine(url)
        self.addAsyncCleanup(engine.dispose)
        async with engine.begin() as conn:
            # Tables and the event sequence stay in this connection's temporary
            # schema. The fixture needs no workspace, user or model records.
            await conn.exec_driver_sql("SET LOCAL search_path = pg_temp")
            for model in (RunRow, AgentRunState, AgentRunSnapshot, AgentRunEvent):
                await conn.execute(
                    sa.schema.CreateTable(
                        model.__table__, include_foreign_key_constraints=()
                    )
                )
            async with AsyncSession(conn) as db:
                await self._check_tool_nul(db)

    async def _check_tool_nul(self, db: AsyncSession) -> None:
        log = "核验\x00结果"
        literal = r"原样保留 \u0000 和 \\u0000"
        run = AgentRun(
            id="run",
            workspace_id="ws",
            agent_id="agent",
            requested_by_user_id="owner",
            conversation_id="chat",
            configuration_source="draft",
            status="running_v2",
            worker_task_id="worker",
            checkpoint={
                "messages": [log],
                "harness": {"questions": [{"text": literal}]},
            },
        )
        await runs.create_agent_run(db, run)
        # A previous tool event may already contain NULs, even in unrelated keys.
        original = {
            "type": "process",
            "event": {"type": "tool", "status": "succeeded", "output": {"stdout": log}},
        }
        await append_agent_run_event(db, "ws", run.id, original)
        self.assertEqual(await pending_session_inputs(db, run.id, []), [])
        first = await enqueue_session_input(db, "ws", run.id, "first", literal)
        second = await enqueue_session_input(db, "ws", run.id, "second", "继续")
        pending = await pending_session_inputs(db, run.id, [])
        self.assertEqual([item["content"] for item in pending], [literal, "继续"])
        loaded = await runs.get_agent_run_by_id(db, run.id, include_events=True)
        assert loaded is not None
        self.assertEqual(loaded.checkpoint, run.checkpoint)
        self.assertEqual(loaded.events[0]["output"], {"stdout": log})
        sequences = [item["sequence"] for item in loaded.session_inputs]
        self.assertEqual(sequences, [first.id, second.id])
        await append_agent_run_event(
            db,
            "ws",
            run.id,
            {
                "type": "response_continuation",
                "previous": {"id": "resp_1", "output": log},
            },
        )
        self.assertIsNone(await continuation(db, run.id, previous_id="other"))
        prior = await continuation(db, run.id, previous_id="resp_1")
        assert prior is not None
        self.assertEqual(prior.event["previous"]["output"], log)
        for consumed, success in ((sequences[:1], False), (sequences, True)):
            self.assertEqual(
                await runs.finalize_agent_run(
                    db,
                    run.id,
                    "worker",
                    status="succeeded",
                    result="完成",
                    events=[],
                    last_error=None,
                    finished_at=utc_now(),
                    session_input_ids=consumed,
                ),
                success,
            )
        following = AgentRun(
            workspace_id="ws",
            agent_id="agent",
            requested_by_user_id="owner",
            conversation_id="chat",
        )
        _, history = await runs.list_conversation_memory_runs(db, following, limit=2)
        self.assertEqual(
            history[0].checkpoint["harness"]["questions"], [{"text": literal}]
        )
        turns = await runs.chat_source_turns(db, following, offset=0, limit=2)
        self.assertEqual([turn["result"] for turn in turns], ["完成"])
        self.assertEqual((await list_agent_run_events(db, run.id))[0].event, original)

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
