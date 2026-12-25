"""Duplicate index cleanup preserves both deployed invitation layouts."""

import unittest
from pathlib import Path

import sqlalchemy as sa
from alembic.migration import MigrationContext
from alembic.operations import Operations
from alembic.util import load_python_file

from app.domain.agents.models import AgentApiCredential
from app.domain.knowledge.models import KnowledgeDocument
from app.domain.platform.models import WorkspaceInvitation
from app.domain.projects.models import ProjectFileVersion
from app.domain.workflows.models import WorkflowDefinition, WorkflowRunDetail

migration = load_python_file(
    Path(__file__).parents[2] / "alembic/versions",
    "202612250003_duplicate_indexes.py",
)

TARGETS = (
    (
        ProjectFileVersion,
        "ix_project_file_versions_path",
        ("project_id", "path", "revision"),
    ),
    (AgentApiCredential, "ix_agent_api_credentials_token_hash", ("token_hash",)),
    (KnowledgeDocument, "ix_knowledge_documents_attachment_id", ("attachment_id",)),
    (WorkflowDefinition, "ix_workflow_definitions_agent_id", ("agent_id",)),
    (WorkflowRunDetail, "ix_workflow_run_details_run_id", ("run_id",)),
    (WorkspaceInvitation, "ix_workspace_invitations_token_hash", ("token_hash",)),
)


class DuplicateIndexTests(unittest.TestCase):
    def test_fresh_models_have_only_unique_keys(self):
        for model, name, columns in TARGETS:
            with self.subTest(index=name):
                table = model.__table__
                self.assertFalse(
                    any(i.name == name and not i.unique for i in table.indexes)
                )
                unique = {tuple(i.columns.keys()) for i in table.indexes if i.unique}
                unique.update(
                    tuple(c.columns.keys())
                    for c in table.constraints
                    if isinstance(c, sa.UniqueConstraint)
                )
                self.assertIn(columns, unique)

    def test_round_trip_and_retry(self):
        for legacy in (False, True):
            with self.subTest(legacy_invitations=legacy):
                self._round_trip(legacy)

    def _round_trip(self, legacy):
        engine = sa.create_engine("sqlite://")
        self.addCleanup(engine.dispose)
        with engine.begin() as db, Operations.context(MigrationContext.configure(db)):
            metadata = sa.MetaData()
            for model, name, columns in TARGETS:
                unique = model is WorkspaceInvitation and not legacy
                table = sa.Table(
                    model.__tablename__,
                    metadata,
                    *(sa.Column(column, sa.String) for column in columns),
                    sa.Index(name, *columns, unique=unique),
                )
                if not unique:
                    table.append_constraint(sa.UniqueConstraint(*columns))
            metadata.create_all(db)
            for operation in (
                migration.upgrade,
                migration.upgrade,
                migration.downgrade,
                migration.downgrade,
                migration.upgrade,
            ):
                operation()
                for model, name, columns in TARGETS:
                    table = metadata.tables[model.__tablename__]
                    unique = model is WorkspaceInvitation and not legacy
                    indexes = sa.inspect(db).get_indexes(table.name)
                    if unique or operation == migration.downgrade:
                        self.assertEqual(
                            [
                                (i["name"], tuple(i["column_names"]), bool(i["unique"]))
                                for i in indexes
                            ],
                            [(name, columns, unique)],
                        )
                    else:
                        self.assertEqual(indexes, [])
                    values = dict.fromkeys(columns, "same")
                    db.execute(table.insert(), values)
                    with self.assertRaises(sa.exc.IntegrityError):
                        db.execute(table.insert(), values)
                    db.execute(table.delete())

    def test_skip_non_equivalent_indexes(self):
        engine = sa.create_engine("sqlite://")
        self.addCleanup(engine.dispose)
        with engine.begin() as db, Operations.context(MigrationContext.configure(db)):
            db.exec_driver_sql("CREATE TABLE workspace_invitations (token_hash TEXT)")
            db.exec_driver_sql(
                "CREATE INDEX ix_workspace_invitations_token_hash ON workspace_invitations(token_hash)"
            )
            db.exec_driver_sql(
                "CREATE UNIQUE INDEX partial ON workspace_invitations(token_hash) "
                "WHERE token_hash IS NOT NULL"
            )
            db.exec_driver_sql(
                "CREATE UNIQUE INDEX different ON workspace_invitations(token_hash COLLATE NOCASE)"
            )
            db.exec_driver_sql(
                "CREATE TABLE workflow_definitions (agent_id TEXT UNIQUE)"
            )
            db.exec_driver_sql(
                "CREATE INDEX ix_workflow_definitions_agent_id ON workflow_definitions(agent_id DESC)"
            )
            definitions = "SELECT sql FROM sqlite_master ORDER BY name"
            before = db.exec_driver_sql(definitions).all()
            for operation in (migration.upgrade, migration.downgrade):
                operation()
                self.assertEqual(db.exec_driver_sql(definitions).all(), before)


if __name__ == "__main__":
    unittest.main()
