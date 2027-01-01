"""Rehearse empty install, upgrade, rollback from backup and re-upgrade in disposable databases."""

from __future__ import annotations

import argparse
import os
import secrets
from contextlib import ExitStack

from scripts.qa_containers import docker, postgres

# Data common to the previous and current schema. No real credentials or exports.
FIXTURE = """
BEGIN;
INSERT INTO users (id, username, email, name, password_hash, is_global_admin,
 must_change_password, is_active, created_at, updated_at)
 VALUES ('qa-user', 'qa-user', 'qa@example.invalid', 'QA', 'disabled', false, true, true, now(), now());
INSERT INTO workspaces (id, name, description, slug, status, is_default, created_at, updated_at)
 VALUES ('qa-space', '回归空间', '', 'qa-space', 'active', false, now(), now());
INSERT INTO workspace_memberships (id, workspace_id, user_id, role, created_at, updated_at)
 VALUES ('qa-membership', 'qa-space', 'qa-user', 'member', now(), now());
INSERT INTO model (id,workspace_id,name,provider,provider_type,api_base,credential_config,
 credential_secret_hints,model_type,model_name,status,meta,created_by_user_id,created_at,updated_at)
 VALUES ('qa-model','qa-space','QA','model_openai_provider','openai_compatible',
 'https://qa.invalid','{}','{}','LLM','synthetic','active','{}','qa-user',now(),now());
INSERT INTO knowledge (id,workspace_id,name,description,status,created_by_user_id,created_at,updated_at)
 VALUES ('qa-kb','qa-space','发运单','','active','qa-user',now(),now());
INSERT INTO agents (id,workspace_id,name,app_type,description,instructions,model_id,
 status,published,created_by_user_id,created_at,updated_at)
 SELECT id,'qa-space',name,kind,'','Keep this text','qa-model','active',false,'qa-user',now(),now()
 FROM (VALUES ('qa-agent','Assistant','agent'),('qa-flow','Draft','workflow')) AS items(id,name,kind);
INSERT INTO agent_knowledge_bases (id,workspace_id,agent_id,knowledge_base_id,created_at)
 VALUES ('qa-binding','qa-space','qa-agent','qa-kb',now());
INSERT INTO workflow_definitions (id,workspace_id,agent_id,revision,graph,graph_hash,
 updated_by_user_id,created_at,updated_at)
 VALUES ('qa-definition','qa-space','qa-flow',1,'{"nodes":[],"edges":[]}',repeat('0',64),'qa-user',now(),now());
INSERT INTO agent_runs (id,workspace_id,agent_id,requested_by_user_id,access_source,
 consumer_id,execution_user_id,conversation_id,root_run_id,depth,goal,created_at)
 VALUES ('qa-run','qa-space','qa-agent','qa-user','console','qa-user','qa-user',
 'qa-chat','qa-run',0,'Show stock',now());
INSERT INTO agent_run_states (run_id,workspace_id,agent_id,access_source,consumer_id,conversation_id,
 worker_generation,status,state_version,attempts,max_attempts,checkpoint_phase,checkpoint,
 grounding_status,grounding_meta,plan,model_usage,result,context_summary,finished_at,updated_at)
 VALUES ('qa-run','qa-space','qa-agent','console','qa-user','qa-chat','unified','succeeded',
 1,1,3,'finished','{}','none','{}','[]','{}','南仓 79','',now(),now());
INSERT INTO agent_run_snapshots (run_id,workspace_id,agent_id,snapshot_schema_version,configuration_source,
 model_id,model_name,instructions,application_snapshot,application_snapshot_hash,knowledge_base_ids,
 tool_snapshots,mcp_tools,skill_snapshots,created_at)
 VALUES ('qa-run','qa-space','qa-agent',1,'draft','qa-model','synthetic','Keep this text',
 '{}',repeat('0',64),'["qa-kb"]','[]','[]','[]',now());
INSERT INTO agent_run_events (run_id,workspace_id,event,created_at)
 VALUES ('qa-run','qa-space','{"type":"complete","sequence":1}',now());
INSERT INTO generated_artifacts (id,workspace_id,run_id,idempotency_key,format,filename,
 relative_path,media_type,content,size_bytes,created_at,expires_at)
 VALUES ('qa-file','qa-space','qa-run','qa-run:stock','txt','stock.txt','stock.txt',
 'text/plain','stock:79',8,now(),now()+interval '24 hours');
COMMIT;
"""
READ_FIXTURE = """
SELECT u.email,w.name,m.role,k.name,model.model_name,f.revision,r.conversation_id,
 s.result,g.filename,convert_from(g.content,'UTF8') FROM workspace_memberships m
JOIN users u ON u.id=m.user_id JOIN workspaces w ON w.id=m.workspace_id
JOIN agents a ON a.workspace_id=w.id AND a.created_by_user_id=u.id AND a.id='qa-agent'
JOIN model ON model.id=a.model_id AND model.workspace_id=w.id
JOIN agent_knowledge_bases b ON b.agent_id=a.id JOIN knowledge k ON b.knowledge_base_id=k.id
JOIN agents flow ON flow.workspace_id=w.id AND flow.app_type='workflow'
JOIN workflow_definitions f ON f.agent_id=flow.id AND f.graph->>'nodes'='[]'
JOIN agent_runs r ON r.agent_id=a.id AND r.consumer_id=u.id
JOIN agent_run_states s ON s.run_id=r.id AND s.status='succeeded'
JOIN agent_run_snapshots snap ON snap.run_id=r.id AND snap.instructions=a.instructions
JOIN agent_run_events e ON e.run_id=r.id AND e.event->>'type'='complete'
JOIN generated_artifacts g ON g.run_id=r.id AND g.workspace_id=w.id
WHERE m.id='qa-membership' AND a.instructions='Keep this text';
"""
EXPECTED = (
    "qa@example.invalid|回归空间|member|发运单|synthetic|1|qa-chat|南仓 79|stock.txt|stock:79"
)


def rehearse(app, database, previous_app=None, previous_revision=None, previous_database=None):
    if not app or app.startswith("-") or (previous_app and previous_app.startswith("-")):
        raise ValueError("Invalid application image")
    if bool(previous_app) == bool(previous_revision):
        raise ValueError("Choose exactly one release baseline")
    with ExitStack() as stack:
        network = "nf-qa-" + secrets.token_hex(8)
        docker("network", "create", "--internal", network)
        stack.callback(docker, "network", "rm", network)
        db, password = stack.enter_context(postgres(database, network=network))
        old, old_password = stack.enter_context(
            postgres(previous_database or database, network=network, alias="previous")
        )

        def query(name, statement, *, server=db):
            return (
                docker(
                    "exec",
                    server,
                    "psql",
                    "-XAt",
                    "-U",
                    "nexaflow",
                    "-d",
                    name,
                    "-v",
                    "ON_ERROR_STOP=1",
                    "-c",
                    statement,
                )
                .decode()
                .strip()
            )

        def migrate(image, name, *command, previous=False):
            env = dict(os.environ, POSTGRES_PASSWORD=old_password if previous else password)
            docker(
                "run",
                "--rm",
                "--pull=never",
                "--network",
                network,
                "-e",
                "POSTGRES_HOST=previous" if previous else "POSTGRES_HOST=db",
                "-e",
                "POSTGRES_USER=nexaflow",
                "-e",
                "POSTGRES_PASSWORD",
                "-e",
                f"POSTGRES_DB={name}",
                "-e",
                "ENVIRONMENT=test",
                "-e",
                "QDRANT_URL=:memory:",
                image,
                "alembic",
                *command,
                env=env,
                timeout=420,
            )

        def verify(name, expected, *, server=db):
            if query(name, "SELECT version_num FROM alembic_version", server=server) != expected:
                raise RuntimeError("Unexpected migration head")
            if query(name, READ_FIXTURE, server=server) != EXPECTED:
                raise RuntimeError("The synthetic workspace, chat or attachment changed")

        def restore(server, name, data):
            docker("exec", server, "createdb", "-U", "nexaflow", name)
            docker(
                "exec",
                "-i",
                server,
                "pg_restore",
                "--exit-on-error",
                "--no-owner",
                "-U",
                "nexaflow",
                "-d",
                name,
                data=data,
            )

        migrate(app, "test_qa", "upgrade", "head")
        migrate(app, "test_qa", "check")
        head = query("test_qa", "SELECT version_num FROM alembic_version")
        if not head or "\n" in head:
            raise RuntimeError("Expected one candidate head")
        print("Fresh PostgreSQL schema verified", head, flush=True)
        migrate(
            previous_app or app, "test_qa", "upgrade", previous_revision or "head", previous=True
        )
        before = query("test_qa", "SELECT version_num FROM alembic_version", server=old)
        if not before or (previous_revision and previous_revision != before):
            raise RuntimeError("Unexpected baseline revision")
        query("test_qa", FIXTURE, server=old)
        verify("test_qa", before, server=old)
        backup = docker("exec", old, "pg_dump", "-Fc", "-U", "nexaflow", "test_qa")
        restore(db, "test_upgrade", backup)
        verify("test_upgrade", before)
        migrate(app, "test_upgrade", "upgrade", "head")
        verify("test_upgrade", head)
        migrate(app, "test_upgrade", "upgrade", "head")
        verify("test_upgrade", head)
        migrate(app, "test_upgrade", "check")
        print("Upgrade verified", before, "->", head, flush=True)
        restore(old, "test_restore", backup)
        verify("test_restore", before, server=old)
        if previous_app:
            migrate(previous_app, "test_restore", "current", "--check-heads", previous=True)
        recovered = docker("exec", old, "pg_dump", "-Fc", "-U", "nexaflow", "test_restore")
        restore(db, "test_restore", recovered)
        verify("test_restore", before)
        migrate(app, "test_restore", "upgrade", "head")
        verify("test_restore", head)
        print("PG_RESTORE_AND_REUPGRADE_OK")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--app", required=True)
    parser.add_argument("--database", required=True)
    parser.add_argument("--previous-database")
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--previous-app")
    group.add_argument("--previous-revision")
    rehearse(**vars(parser.parse_args()))
