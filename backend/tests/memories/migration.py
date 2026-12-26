"""The memory migration upgrades and removes only its own account-owned data."""

import importlib.util
import unittest
from pathlib import Path
from unittest.mock import patch

import sqlalchemy as sa
from alembic.migration import MigrationContext
from alembic.operations import Operations
from sqlalchemy.exc import IntegrityError


def load_migration(filename):
    path = Path(__file__).parents[2] / "alembic/versions" / filename
    spec = importlib.util.spec_from_file_location(path.stem, path)
    assert spec is not None and spec.loader is not None
    migration = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(migration)
    return migration


def create_parents(connection):
    connection.exec_driver_sql("PRAGMA foreign_keys=ON")
    metadata = sa.MetaData()
    for name in ("workspaces", "agents", "users", "agent_runs"):
        table = sa.Table(
            name, metadata, sa.Column("id", sa.String(36), primary_key=True)
        )
        table.create(connection)
        connection.execute(table.insert().values(id="existing"))


class MigrationTests(unittest.TestCase):
    def test_api_profiles_keep_member_data_and_isolate_subjects(self):
        columns = load_migration("202612250005_api_memory_profiles.py")
        index = load_migration("202612250006_api_memory_owner.py")
        engine = sa.create_engine("sqlite://")
        self.addCleanup(engine.dispose)
        with engine.begin() as db, Operations.context(MigrationContext.configure(db)):
            create_parents(db)
            db.exec_driver_sql(
                "CREATE TABLE agent_api_credentials (id TEXT PRIMARY KEY)"
            )
            db.exec_driver_sql("INSERT INTO agent_api_credentials VALUES ('a'), ('b')")
            load_migration("202611190004_user_memories.py").upgrade()
            load_migration("202612200005_user_interests.py").upgrade()
            db.exec_driver_sql("""
                INSERT INTO user_memory_preferences (id, workspace_id, user_id, created_at)
                VALUES ('member', 'existing', 'existing', CURRENT_TIMESTAMP)
            """)
            db.exec_driver_sql("""
                INSERT INTO user_memories (id, profile_id, category, key, content, origin,
                    source_created_at, created_at, updated_at)
                VALUES ('memory', 'member', 'preference', 'language', 'Chinese',
                    'manual', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
            """)
            db.exec_driver_sql("""
                INSERT INTO user_memory_jobs (id, profile_id, run_id, epoch, status, available_at)
                VALUES ('job', 'member', 'existing', 0, 'pending', CURRENT_TIMESTAMP)
            """)
            db.exec_driver_sql("""
                INSERT INTO user_interests (id, profile_id, topic_key, topic, keywords,
                    status, conversations, source_quote, updated_at)
                VALUES ('interest', 'member', 'cats', 'Cats', '[]', 'confirmed', '[]',
                    '', CURRENT_TIMESTAMP)
            """)
            columns.upgrade()
            index.upgrade()
            profiles = sa.Table(
                "user_memory_preferences", sa.MetaData(), autoload_with=db
            )
            insert = profiles.insert().values(
                id="first",
                workspace_id="existing",
                credential_id="a",
                subject_hash="1" * 64,
                automatic=False,
                created_at=sa.func.now(),
            )
            db.execute(insert)
            db.execute(insert.values(id="other-user", subject_hash="2" * 64))
            db.execute(insert.values(id="other-key", credential_id="b"))
            with self.assertRaises(IntegrityError):
                db.execute(insert.values(id="duplicate"))
            distinct = insert.values(id="invalid", subject_hash="3" * 64)
            for invalid in (
                {"user_id": "existing"},
                {"credential_id": None},
                {"subject_hash": None},
                {"subject_hash": "short"},
                {"automatic": True},
                {"credential_id": "missing"},
            ):
                with self.subTest(invalid=invalid), self.assertRaises(IntegrityError):
                    db.execute(distinct.values(**invalid))
            for migration in (index, columns):
                with self.assertRaisesRegex(RuntimeError, "Clear API memory profiles"):
                    migration.downgrade()
            with self.assertRaises(IntegrityError):
                db.execute(insert.values(id="duplicate-after-blocked-downgrade"))
            db.exec_driver_sql("DELETE FROM agent_api_credentials WHERE id='a'")
            self.assertEqual(
                set(db.scalars(sa.select(profiles.c.id))), {"member", "other-key"}
            )
            db.exec_driver_sql("DELETE FROM agent_api_credentials")
            index.downgrade()
            columns.downgrade()
            restored = sa.Table(profiles.name, sa.MetaData(), autoload_with=db)
            self.assertFalse(restored.c.user_id.nullable)
            self.assertNotIn("credential_id", restored.c)
            self.assertNotIn("subject_hash", restored.c)
            self.assertEqual(
                db.exec_driver_sql("""
                    SELECT content, user_memory_jobs.status, topic FROM user_memories
                    JOIN user_memory_jobs USING(profile_id)
                    JOIN user_interests USING(profile_id) WHERE profile_id = 'member'
                """).one(),
                ("Chinese", "pending", "Cats"),
            )
            self.assertFalse(db.exec_driver_sql("PRAGMA foreign_key_check").all())

    def test_shared_profiles_keep_ids_and_reject_ambiguous_owners(self):
        migration = load_migration("202612250001_shared_memory_profiles.py")
        engine = sa.create_engine("sqlite://")
        self.addCleanup(engine.dispose)
        with engine.begin() as db, Operations.context(MigrationContext.configure(db)):
            db.exec_driver_sql("""
                CREATE TABLE user_memory_preferences (
                    id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, user_id TEXT NOT NULL,
                    agent_id TEXT NOT NULL, automatic BOOLEAN NOT NULL, epoch INTEGER NOT NULL,
                    CONSTRAINT uq_user_memory_owner UNIQUE(workspace_id, agent_id, user_id)
                )
            """)
            db.exec_driver_sql("""
                CREATE INDEX ix_user_memory_preferences_agent_id
                ON user_memory_preferences(agent_id)
            """)
            db.exec_driver_sql("""
                INSERT INTO user_memory_preferences VALUES
                ('first', 'ws', 'user', 'a', FALSE, 4), ('second', 'ws', 'user', 'b', TRUE, 2)
            """)
            db.exec_driver_sql("""
                CREATE TABLE user_memory_jobs (
                    profile_id TEXT REFERENCES user_memory_preferences(id) ON DELETE CASCADE
                )
            """)
            db.exec_driver_sql("INSERT INTO user_memory_jobs VALUES ('first')")
            with self.assertRaisesRegex(RuntimeError, "Multiple memory profiles"):
                migration.upgrade()
            self.assertEqual(
                db.scalar(sa.text("SELECT count(*) FROM user_memory_preferences")), 2
            )
            db.exec_driver_sql(
                "DELETE FROM user_memory_preferences WHERE id = 'second'"
            )
            migration.upgrade()
            migration.downgrade()
            migration.upgrade()
            self.assertEqual(
                db.exec_driver_sql("""
                    SELECT id, automatic, epoch FROM user_memory_preferences
                    JOIN user_memory_jobs ON profile_id = id
                """).one(),
                ("first", False, 4),
            )
            self.assertFalse(db.exec_driver_sql("PRAGMA foreign_key_check").all())
            insert = sa.text("""
                INSERT INTO user_memory_preferences (id, workspace_id, user_id, automatic, epoch)
                VALUES ('next', :workspace, 'user', TRUE, 0)
            """)
            with self.assertRaises(IntegrityError):
                db.execute(insert, {"workspace": "ws"})
            db.execute(insert, {"workspace": "other"})

    def test_interest_topics_unique_per_profile_and_cascade_on_delete(self):
        initial = load_migration("202611190004_user_memories.py")
        migration = load_migration("202612200005_user_interests.py")
        engine = sa.create_engine("sqlite://")
        self.addCleanup(engine.dispose)
        with engine.begin() as db, Operations.context(MigrationContext.configure(db)):
            create_parents(db)
            initial.upgrade()
            db.exec_driver_sql("""
                INSERT INTO user_memory_preferences (id, workspace_id, user_id, created_at)
                VALUES ('profile', 'existing', 'existing', CURRENT_TIMESTAMP)
            """)
            migration.upgrade()
            interests = sa.Table("user_interests", sa.MetaData(), autoload_with=db)
            statement = interests.insert().values(
                profile_id="profile",
                topic_key="ai",
                topic="AI",
                keywords=[],
                status="pending",
                conversations={},
                source_quote="",
                updated_at=sa.func.now(),
            )
            db.execute(statement.values(id="interest"))
            with self.assertRaises(IntegrityError):
                db.execute(statement.values(id="duplicate"))
            with self.assertRaises(IntegrityError):
                db.execute(
                    statement.values(id="invalid", topic_key="new", status="invalid")
                )
            db.exec_driver_sql("DELETE FROM users")
            self.assertIsNone(db.scalar(sa.select(interests.c.id)))
            migration.downgrade()
            self.assertNotIn("user_interests", sa.inspect(db).get_table_names())
            migration.upgrade()
            self.assertIn("user_interests", sa.inspect(db).get_table_names())

    def test_automatic_default_preserves_existing_choices(self):
        migration = load_migration("202611200001_automatic_memory_default.py")
        engine = sa.create_engine("sqlite://")
        try:
            with engine.begin() as connection:
                profiles = sa.Table(
                    "user_memory_preferences",
                    sa.MetaData(),
                    sa.Column("id", sa.String(36), primary_key=True),
                    sa.Column(
                        "automatic", sa.Boolean(), nullable=False, server_default=sa.false()
                    ),
                )
                profiles.create(connection)
                connection.execute(
                    profiles.insert(),
                    [
                        {"id": "disabled", "automatic": False},
                        {"id": "enabled", "automatic": True},
                    ],
                )
                with patch.object(
                    migration, "op", Operations(MigrationContext.configure(connection))
                ):
                    migration.upgrade()
                    connection.execute(profiles.insert().values(id="new"))
                    self.assertEqual(
                        dict(connection.execute(sa.select(profiles)).all()),
                        {"disabled": False, "enabled": True, "new": True},
                    )
                    migration.downgrade()
                    connection.execute(profiles.insert().values(id="after-downgrade"))
                    self.assertEqual(
                        dict(connection.execute(sa.select(profiles)).all()),
                        {
                            "disabled": False,
                            "enabled": True,
                            "new": True,
                            "after-downgrade": False,
                        },
                    )
        finally:
            engine.dispose()

    def test_upgrade_cascades_and_downgrade(self):
        migration = load_migration("202611190004_user_memories.py")
        engine = sa.create_engine("sqlite://")
        try:
            with engine.begin() as connection:
                create_parents(connection)
                with patch.object(
                    migration, "op", Operations(MigrationContext.configure(connection))
                ):
                    migration.upgrade()
                    self.assertTrue(
                        {
                            "user_memory_preferences",
                            "user_memories",
                            "user_memory_jobs",
                        }.issubset(sa.inspect(connection).get_table_names())
                    )
                    connection.exec_driver_sql("""
                        INSERT INTO user_memory_preferences
                        (id, workspace_id, user_id, created_at)
                        VALUES ('profile', 'existing', 'existing', CURRENT_TIMESTAMP)
                    """)
                    connection.exec_driver_sql("""
                        INSERT INTO user_memories
                        (id, profile_id, category, key, content, origin,
                         source_created_at, created_at, updated_at)
                        VALUES ('memory', 'profile', 'preference', 'language', 'Chinese',
                                'manual', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
                    """)
                    connection.exec_driver_sql("""
                        INSERT INTO user_memory_jobs
                        (id, profile_id, run_id, epoch, status, available_at)
                        VALUES ('job', 'profile', 'existing', 0, 'pending', CURRENT_TIMESTAMP)
                    """)
                    self.assertEqual(
                        connection.scalar(
                            sa.text("SELECT automatic FROM user_memory_preferences")
                        ),
                        0,
                    )
                    connection.exec_driver_sql("DELETE FROM users")
                    for table in (
                        "user_memory_preferences",
                        "user_memories",
                        "user_memory_jobs",
                    ):
                        self.assertEqual(
                            connection.scalar(sa.text(f"SELECT COUNT(*) FROM {table}")),
                            0,
                        )
                    migration.downgrade()
                    self.assertNotIn(
                        "user_memories", sa.inspect(connection).get_table_names()
                    )
                    self.assertEqual(
                        connection.scalar(sa.text("SELECT id FROM agents")), "existing"
                    )
                    migration.upgrade()
                    self.assertIn(
                        "user_memories", sa.inspect(connection).get_table_names()
                    )
        finally:
            engine.dispose()

    def test_task_scope_preserves_legacy_rows_and_enforces_unique_keys(self):
        initial = load_migration("202611190004_user_memories.py")
        columns = load_migration("202612200003_memory_scope_columns.py")
        keys = load_migration("202612200004_memory_scope_key.py")
        engine = sa.create_engine("sqlite://")
        self.addCleanup(engine.dispose)
        with engine.begin() as db, Operations.context(MigrationContext.configure(db)):
            create_parents(db)
            initial.upgrade()
            db.exec_driver_sql("""
                INSERT INTO user_memory_preferences (id, workspace_id, user_id, created_at)
                VALUES ('profile', 'existing', 'existing', CURRENT_TIMESTAMP)
            """)
            db.exec_driver_sql("""
                INSERT INTO user_memories
                (id, profile_id, category, key, content, origin,
                 source_created_at, created_at, updated_at)
                VALUES ('original', 'profile', 'preference', 'report', 'keep', 'manual',
                        CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
            """)
            columns.upgrade()
            keys.upgrade()
            self.assertEqual(
                db.exec_driver_sql(
                    "SELECT agent_id, access_source, recall_terms FROM user_memories"
                ).one(),
                ("", "", ""),
            )

            def insert(
                row_id, category="episode", agent="a", access="public", project=""
            ):
                db.exec_driver_sql(
                    """INSERT INTO user_memories
                    (id, profile_id, category, key, content, origin, agent_id, access_source,
                     project_id, source_created_at, created_at, updated_at)
                    VALUES (?, 'profile', ?, 'report', 'task', 'automatic', ?, ?, ?,
                            CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)""",
                    (row_id, category, agent, access, project),
                )

            insert("public")
            insert("console", access="console")
            insert("other", category="experience", agent="b")
            insert("project", category="progress", project="p")
            for invalid in (
                {"category": "experience"},
                {"agent": ""},
                {"agent": "c", "access": "api"},
                {"agent": "c", "category": "progress"},
                {"agent": "c", "category": "preference"},
            ):
                with self.subTest(invalid=invalid), self.assertRaises(IntegrityError):
                    insert("invalid", **invalid)

            keys.downgrade()
            columns.downgrade()
            self.assertEqual(
                db.exec_driver_sql("SELECT id, content FROM user_memories").all(),
                [("original", "keep")],
            )
            self.assertEqual(
                sa.inspect(db).get_unique_constraints("user_memories")[0][
                    "column_names"
                ],
                ["profile_id", "project_id", "key"],
            )


if __name__ == "__main__":
    unittest.main()
