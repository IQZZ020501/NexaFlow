# AGENTS.md

Instructions for coding agents working in this repository. The applicable
global instructions remain in force; this file adds narrower repository rules
and overrides generic Skill guidance only where it explicitly describes the
current stack or workflow. It applies to the entire repository unless a more
specific `AGENTS.md` exists in a subdirectory.

Treat each rule as scoped to the files or workflow it names. A command example
or release procedure is not authorization to modify external state.

## 1. Required Skills

- Before implementing FastAPI routes, dependencies, request/response schemas,
  or streaming behavior, read and follow `fastapi` where it is compatible with
  this repository.
- Before implementing or reorganizing React/Next.js components, routes, or
  frontend directory structure, read and follow `react-templates` where it is
  compatible with this repository.
- Documentation-only changes, read-only investigation, and work outside those
  surfaces do not trigger these Skills unless their guidance is directly
  relevant.
- Repository rules and inspected local patterns override generic Skill
  defaults. In particular, keep the existing Next.js deployment, SQLAlchemy
  `AsyncSession`, async route, and project-tooling conventions; do not introduce
  FastAPI static frontend serving, SQLModel, synchronous database paths, or new
  tooling merely because a Skill recommends them generically.
- If an applicable Skill is unavailable, state that before coding and proceed
  from repository evidence when the task remains unambiguous; stop only when
  the missing guidance leaves a material implementation or safety decision.

## 2. Project Notes

These facts and constraints apply only when a change touches the named area.
Existing exceptions in the codebase are not precedents for new code and should
not trigger unrelated cleanup.

- `backend/` is a Python project using `pyproject.toml`, Python `>=3.11`, and
  `uv.lock`. Local development, CI and Python images default to Python 3.14.
  `backend/app/` contains the FastAPI backend package.
- Backend routes are async FastAPI with SQLAlchemy `AsyncSession`; do not add
  new synchronous database access paths.
- Backend code follows a layer-first, feature-second layout: technical layers
  (`api/` HTTP, `application/` use cases, `adapters/` concrete port
  implementations, `infra/` config, DB session, data access, storage) cross-cut
  module-owned business domains under `domain/`; shared cross-domain ORM
  entities live in `domain/platform/` (User, Workspace, Team, permissions).
  Within each layer, feature packages group the files (for example
  `application/agents/runs/`, `domain/knowledge/documents/`), with large features
  split further by real responsibility (`access`, `runs`, `tools`, `retrieval`,
  `documents`, `catalog`). Schemas stay in `app/schemas/` and Celery task entry
  points in `app/tasks/`.
  When adding a new business domain, add a self-contained module directory
  under `app/domain/<feature>/` (entities plus services), expose use cases
  through `app/application/`, and keep HTTP routers thin in `app/api/v1/`.
- The overall style is a layered modular monolith; see
  `docs/MODULAR_MONOLITH.md`. HTTP and cross-feature application callers use
  the interfaces declared in `backend/scripts/module_boundaries.py` and only
  names in their static `__all__`. Register new application modules and declare
  allowed dependencies there. Keep application-feature and domain-feature
  dependency graphs individually acyclic. `agents/integration.py` is the
  Workflow-facing Agent interface. Shared publication context and temporary
  uploads belong to `application/publications/` and `application/uploads/`;
  durable upload cleanup belongs to `domain/uploads/`. Shared definition value
  operations live in `domain/applications/definitions.py`. Worker composition
  belongs to `app/bootstrap/`; use cases dispatch Runs through `ports/runs.py`.
- Apply this dependency direction to new or changed backend code:
  - `api/v1/` routers keep HTTP concerns thin and use `application/`,
    `schemas/`, and `api/deps.py`. Existing direct imports from `entities/` or
    `infra/` are legacy exceptions: do not expand them, and do not
    refactor them unless the requested change requires it.
  - `application/` may import `entities/`, `domain/`, `ports/`,
    `infra/`, and `schemas/`. It accesses capabilities through
    `app/ports/`, except for pure capability algorithms or validation functions
    it deliberately composes directly (for example retrieval ranking math or
    credential normalization).
  - Business services under `domain/` may import `entities/`, `ports/`,
    `infra/`, `schemas/`, and other domain modules, but never
    `application/` or concrete adapter implementations.
  - `adapters/` may import `infra/` and its own modules, but never
    `domain/`, `schemas/`, or `application/`. LLM and RAG adapters use
    `app.entities.models.RegisteredModel` for model type annotations.
  Business rules and status constants live in `domain/` (repositories
  import them from the domain models). Consume infrastructure through an
  interface where implementation swapping matters (for example
  `infra/storage/object_storage.py::ObjectStorage`); domain services must not
  import the concrete implementation.
- Capability contracts live in `app/ports/` (Protocols plus delegate functions
  for LLM providers, MCP clients, vector store and enterprise identity; parsing
  and the tool runtime live inside their features). Swapping an implementation
  (for example Qdrant to Milvus) should touch only the adapter module and its
  port factory.
- Data isolation: pure domain entities live in `app/entities/` (dataclasses
  mirroring the database columns); `app/domain/platform/models.py` and other
  `app/domain/<feature>/models.py` hold the SQLAlchemy database models.
  Repositories (`app/infra/db/repositories/<feature>/`) map ORM ↔ entities via
  `app/infra/db/mapping.py` helpers and own all `db.add/delete/refresh/flush`;
  business services in `domain/` and `application/` use entities rather than ORM
  models and coordinate transactions via the `db` unit-of-work
  (`db.commit()`/`db.rollback()`). New models: add the entity to
  `app/entities/`, keep the ORM class in its current models module
  (`app/domain/platform/` for cross-domain shared entities), and
  expose create/save/refresh/delete wrappers on the repository. ORM model
  modules and explicit model-registration imports are the narrow exceptions;
  they are not a pattern for business logic.
- Permanent user deletion keeps authored content, execution history, and
  immutable snapshots: those columns store the former account id as an opaque
  `String(36)` without a `users` foreign key (`audit_logs.actor_user_id` is the
  original example), so a departing account never blocks the delete. Rows that
  belong to the account itself keep their foreign key and are removed by
  `application/identity/service.py::delete_user_permanently` (refresh sessions,
  workspace/team memberships, uploads, MCP servers created by the user, and
  Agent Skill / Application Tool bindings the user authorized). New user
  references must pick one of those two shapes deliberately.
- Agent Run persistence separates identity/caller/lineage in `agent_runs`,
  mutable lease/checkpoint/result data in `agent_run_states`, immutable
  execution configuration in `agent_run_snapshots`, and append-only history
  in `agent_run_events`. All Agent, Workflow, and test Tool executions use
  `tool_invocations`; do not recreate an `agent_tool_calls` table or dual-write
  ledger.
- Agent Run execution budgets for runtime, turns, and tool calls, non-secret
  model configuration fingerprints, and knowledge resource metadata are frozen
  in `agent_run_snapshots`; the legacy `max_model_tokens` snapshot field remains
  for compatibility but is not enforced as a cumulative Agent token ceiling.
  The overall execution deadline is initialized on first claim in
  `agent_run_states` and is not reset by worker retries.
  The Agent core is a generic model/tool loop: knowledge retrieval,
  MCP and executable Skills are optional tools, not mandatory RAG stages.
  There is no grounding verifier, hidden answer manifest, or evidence gate.
  `domain/agents/runtime/session.py` composes context compaction, trusted
  extension hooks, and the authorized capability registry. Skill catalogs are
  injected initially and pinned definitions are loaded through `load_skill`.
  Session inputs are append-only `agent_run_events` records, with consumed IDs
  in checkpoint; enqueue and successful finalization share the RunState lock.
  Do not bypass the tool ledger or reset frozen budgets when adding input.
  Top-level console and public Runs freeze implicit interactive capabilities
  in `application_snapshot.interactive_tools`. `spawn_agent` and `wait_agent`
  delegate at most four read-only tasks per chat Run, two concurrently.
  Subagents v2 adds `send_message` for active tasks and `followup_task` for
  successful tasks within that same parent Run. Reuse the child's input
  queue, checkpoint and remaining budget. Keep one-level lineage, the original
  deadline, limited tool access, parent-only chat history and the unified
  invocation ledger intact. See `docs/AGENTS_RUNTIME.md`.
  `ask_user` pauses for an answer
  tied to the invocation ID. `view_image` needs authorized sandbox execution
  and native image inputs or an accessible VISION model. Keep preview bytes
  out of checkpoints, Run events and tool results.
  Loading an authorized Skill with `.py` or `.js` files automatically activates
  `run_skill_script` only when that Tool is already in the Run's capability
  catalog; the active loadout persists in the checkpoint.
- Workspace automations pin published Agent/Workflow versions or the immutable
  private snapshot of an owner's unpublished mailbox Agent. Freeze inputs at
  receipt time. `automation_executions` is the deduplicated receipt/dispatch ledger;
  the existing four Run tables remain authoritative for execution. Lock the
  automation before its execution receipt. Background Beat recovers dispatches
  and reconciles per-user `user_notifications`; Redis is only a live update hint.
  Automation Runs retain caller identity separately from the publication's
  execution identity, recheck caller access at claim/resume, and never reset the
  original deadline on approval/form resume. When creating a schedule or
  changing its target version, require at least one matching grant if the
  published Agent declares personal integrations. Pin only the owner's
  existing matching grants. Keep grants for other versions intact. Never
  acquire new grants at execution or use personal integrations from webhooks.
  Webhook signatures cover timestamp,
  event ID and raw body; never put credentials or result bodies in notifications.
  See `docs/AUTOMATIONS.md` for scope, protocol and validation.
- Pure unit suites (no DB, no HTTP, no network) for business rules and
  services with mocked ports/repositories live per feature under
  `backend/tests/<feature>/unit.py` (for example `tests.knowledge.unit`); run
  them like the other suites with `uv run python -m tests.<feature>.unit`.
- Large domain modules are split by concern with a facade keeping the public
  API stable: `application/agents/__init__.py` re-exports the agents use-case
  surface while implementations live in `agents/access/`, `agents/runs/`, and
  `agents/tools/`; `domain/knowledge/service.py` re-exports the knowledge
  facade over `knowledge/bases/`, `knowledge/documents/`, and
  `knowledge/tasks/`. Keep this pattern when a domain module grows:
  implementation files per concern, facade module for importers.
- Hand-written SQL goes under `backend/app/infra/db/sql/<feature>/` for
  explicit write workflows, seed data, and complex queries; keep parameter
  binding in Python services.
- Root `docker-compose.yml` is the only Compose file and is self-contained for
  single-host pull-only deployment: edit `x-settings` credentials and website
  values, then use standard `docker compose pull` / `up -d --wait`. Published
  images use explicit version tags only in `x-images` and inline TOML. Release images use
  `nexaflow-app`, `nexaflow-postgres`, and `nexaflow-sandbox` with the same SemVer
  tag. For each release, sync the verified Compose asset back to the root
  through a PR. Keep the release header and version tags
  identical to the asset. Pin third-party images for local development and
  the next release in `deploy/vendor-images.toml`. Keep OpenSandbox server,
  SDK, execd and egress on the same release. The release renderer updates
  both the preload anchors and inline TOML.
  `scripts/release.py` verifies published tags, digests
  and both Linux architectures, then packages this template and `SHA256SUMS` without
  publishing or starting services. The manually dispatched Release workflow
  requires successful push CI on `main`. Numbered prereleases build all three
  images after coverage gates. Stable tags promote an exact matching, qualified
  RC by digest. Both paths check anonymous access and run isolated native Linux
  installs before creating a Release. See `docs/RELEASE.md` for evidence,
  permissions and rollback. Invoking Release requires release authorization.
  OpenSandbox TOML remains inline
  through `configs.content`. Compose runs eight resident containers (`api`,
  `frontend`, `worker`, `agent-worker`, PostgreSQL, Redis, Qdrant, `opensandbox`)
  plus one-shot `migrate` and three `*-image` pre-pull services. Set a private
  `sandbox-api-key` before startup. Migration, API and both workers require
  authenticated OpenSandbox readiness. Business containers reuse
  `x-images.app` with isolated `frontend` environment variables. Do not add
  per-environment Compose files or a deployment wrapper. Root `.env.example` remains the only local-development env template;
  host backend commands use private root `.env`, which is not injected into
  deployment containers. The first bootstrap admin uses deployment credentials
  and is fenced once by `bootstrap_state`; newly provisioned managed accounts
  receive the fixed 24-hour temporary initial password (NexaFlow@123..) and
  must change it on first login. Local operator
  account recovery uses the read-only-by-default
  `backend/scripts/recover_user_password.py` CLI by immutable user ID (never
  env-driven auto-recovery or role elevation).
  Keep stable runtime policy defaults in `infra/config/settings.py` and omit
  them from the template; keep operator-managed product settings in PostgreSQL.
  Backward-compatible advanced environment overrides may remain supported
  without being copied into every installation.
- `JWT_SECRET_KEY` and `MODEL_SECRET_KEY` are the deployment keys created once
  and stored in `platform_secrets`. API and Worker startup resolve them through
  `infra/security/keyring.py`: a missing row is created from the environment
  value or a generated value, and an existing row always wins and is never
  rewritten. `.env.example` deliberately omits both variables, so environment
  values only seed an empty store and a regenerated or edited `.env` cannot
  invalidate sessions or orphan stored ciphertext. Never re-derive these keys
  from anything else, and never log them.
- Application exports use a portable, checksummed `.nf` v2 file. Do not
  include credentials or rely on matching deployment keys. Only legacy v1
  imports read the existing `nf_file_encryption_key` row. Recheck resource
  access in the destination workspace before creating an unpublished draft.
- `backend/alembic/` contains database migrations; production data is
  PostgreSQL-backed.
- Add indexes on existing large PostgreSQL tables in dedicated Alembic
  revisions using an autocommit block and `postgresql_concurrently=True`
  for creation and removal. Keep ordinary index DDL for SQLite test paths.
- The unified Compose topology runs Alembic through a
  one-shot `migrate` service. `api`, `worker`, and `agent-worker` depend on its
  successful completion, and `frontend` depends on `api` (`service_healthy`);
  the `migrate` service reuses the application image rather than requiring a
  separate migration image.
- Knowledge keyword retrieval uses `pg_search` 0.28.3 BM25 over
  `knowledge_document_chunks.search_text` with the Jieba tokenizer. The bundled
  PostgreSQL 17 image installs that pinned extension plus its `pgvector`
  1.0.0 dependency. External PostgreSQL deployments must install both before running
  migrations and preload `pg_search` before PostgreSQL starts. Qdrant remains
  the application vector store. Do not silently fall back to `ts_rank_cd`,
  because that changes the declared ranking semantics.
- Knowledge retrieval uses vector search and PostgreSQL BM25 with optional
  reranking. Knowledge graph extraction, traversal, visualization, reference
  expansion and their ORM storage have been removed. Historical migrations
  remain in the Alembic chain; the removal migration deletes obsolete data,
  imported files and derived collections. Keep answer source citations intact.
- Regression suites live in `backend/tests/` and run from `backend/` with
  `uv run python -m tests.<suite>`.
- Knowledge parsing, indexing, and durable deletion cleanup run through Celery
  with Redis; API and worker instances must share the local `KNOWLEDGE_STORAGE_DIR`
  or identical private `OBJECT_STORAGE_BACKEND=s3` settings and
  use the same `QDRANT_URL`. Deletion cleanup intent is persisted in
  `knowledge_storage_cleanups`; Celery Beat redispatches due records, so do not
  replace it with best-effort post-commit cleanup.
- Knowledge retrieval evaluation also runs through the leased Celery knowledge
  task runner and reuses the production retrieval path. Evaluation is mutually
  exclusive with parse/index/rebuild work for the same knowledge base; result
  and progress writes must remain in one lease-checked transaction.
- Root `make dev` is the complete local development entrypoint. Its standard-library
  Python supervisor creates missing private local configuration, syncs dependencies,
  builds the local PostgreSQL and OpenSandbox execution images when inputs
  change, preloads missing pinned execd and egress images for the local
  control plane, starts PostgreSQL/Redis/Qdrant and local OpenSandbox by default,
  applies Alembic migrations, then supervises Uvicorn, Celery and Next.js with
  one shutdown boundary. External hosts must be reachable when configured.
  `make doctor` checks local prerequisites without starting services. A failed
  startup also runs diagnostics. `make dev-daemon` waits for readiness and logs
  to private `deploy/data/dev/supervisor.log`. `make stop` requests shutdown only
  of this checkout's background supervisor. It leaves Docker infrastructure
  and pre-existing services alone.
  Use `--no-sandbox` only for isolated local tests. Use root `make dev-rebuild`
  to force local image builds. `make dev-sandbox` remains a compatibility alias.
  `make sandbox-image` only builds the standalone execution image. `cd backend && make dev`
  remains the API-only entrypoint.
- `cd backend && make worker` starts Celery without a local execution broker,
  root requirement, or local execution runtime. Both this target and root
  `make dev` use `backend/scripts/dev_worker.py` for local reloads. Let Celery
  drain tasks and exit before replacing its embedded Beat. Keep Compose on
  the direct `scripts/worker.py` entrypoint. Production settings require
  authenticated OpenSandbox configuration. Development and test workers may
  run without execution. Unavailable execution fails closed.
- `scripts/worker.py --role` selects a worker's queues: `all` (default, local
  development) serves every queue with the embedded Beat; `background` serves
  the `celery` queue with the embedded Beat and must stay a single instance;
  `agents` serves `agents-legacy`/`agents-v2` on a threads pool without Beat,
  so concurrent runs share one process event loop. Compose runs `worker`
  (`--role=background`, singleton Beat — do not scale) and `agent-worker`
  (`--role=agents`, no Beat) as separate services; scale Agent workers
  horizontally with `docker compose up -d --wait --scale agent-worker=N`
  (no separate `agent-workers` profile).
  Code reached from
  Agent or Workflow runs must not block that event loop; offload blocking
  calls with `asyncio.to_thread`.
- Agent/Workflow submissions enter a PostgreSQL-backed bounded queue. Shared
  Run/workspace/caller and model-request admission is authoritative across
  workers; Redis only coalesces `app.runs.wake` hints. The dispatcher sends
  capacity-sized workspace round-robin batches, with FIFO among eligible work
  within each workspace. Active Runs retain queue capacity through pauses and
  model waits; model admission yields the delivery with its checkpoint, original
  deadline and retry budget intact. See `docs/RUN_RELIABILITY.md` for limits.
  `backend/scripts/harness_load.py` requires explicitly empty loopback test
  PostgreSQL/Redis databases and exercises HTTP plus two real Celery workers
  against a local fake model; it never establishes production/sandbox capacity.
- Beat re-publishes a claimable Agent Run only when its last delivery is
  overdue (`agent_run_states.redispatched_at` plus the lease length), and a
  delivery that finds another worker holding a live lease ends as
  `RUN_LEASED` instead of retrying; keep recovery bounded rather than
  re-publishing every queued run on each sweep.
- Agent and workflow uploads are one-time and expire after 24 hours. Cleanup
  intent is persisted in `workflow_upload_storage_cleanups` and recovered by
  Celery Beat; user, Agent, and workspace deletion must queue cleanup first.
- Registered LLM calls reserve workspace monthly token capacity per provider
  request and settle reported usage once; Run summaries are never charged again.
  Timeout, cancellation and missing usage retain their reservation until explicit
  provider reconciliation. This admission estimate is not a provider billing or
  money hard cap. VISION, embedding, reranker and image APIs remain outside it.
  Preserve the ledger on rollback; operational procedures live in
  `docs/RUN_RELIABILITY.md`.
- Agent-generated files use safe filenames with arbitrary common extensions
  and are capped at 5 MiB. Files linked to a persisted Run stay in PostgreSQL
  until their conversation/application is deleted; standalone files expire
  after 24 hours. Download bearer URLs still expire after 24 hours. Before bash
  executes, the latest saved version of each file in that same workspace,
  application, access source, consumer, execution user and conversation is
  restored into the Run-private `/workspace/outputs/`. Restoring a path happens
  once per guest and never replaces in-progress edits. Pass authorized file
  metadata to the execution port and load only missing paths in batches of up
  to 64 files and 5 MiB under the command's lease. Each changed export
  creates a separate immutable artifact and preserves its relative path.
  Generated PNGs use random UUIDv4 bearer
  URLs instead, limited to image content and the same 24-hour download lifetime; older
  signed PNG URLs remain valid until expiration. A generated image is named
  after the request instead of a fixed placeholder: the image Tool accepts an
  optional `filename`, the model names it from the user's own wording, and
  `domain/artifacts/services.py::artifact_filename_from_label` sanitizes and
  truncates it — falling back to the prompt wording and then to a fixed default.
  That name is what the download and the chat surface both show. Every download
  response is an attachment with `nosniff`; HTML additionally receives a
  restrictive CSP.
- Identity email uses the global administrator SMTP settings and trusted site
  URL. Invitation, welcome, and password-change messages are persisted as
  encrypted `email_deliveries` and recovered by Celery Beat; password-reset
  links store only a token hash and expire after 30 minutes.
- Knowledge parsing uses MarkItDown for DOCX, PPTX, XLSX, XLS, HTML, CSV, and
  ZIP. PDF parsing uses pypdf for text layers. Only an explicit
  `recognize_scans` request renders non-text pages with pypdfium2 and Pillow
  and sends nonblank pages to an authorized VISION model. The
  knowledge upload UI and API accept exactly DOCX, MD, MARKDOWN, PDF, TXT,
  PPTX, XLSX, XLS, HTML, CSV, JSON, XML, and ZIP. Every parsed document,
  including QA-table imports, persists a canonical UTF-8 Markdown artifact;
  the document detail page reads that artifact and renders it as Markdown.
  The unified application image does not include Tesseract or OCR language
  data.
- QA-table import is opt-in (`import_mode=qa`) and uses read-only openpyxl for
  XLSX plus the Python CSV module for UTF-8, UTF-16 and GB18030 CSV. It requires question/answer
  headers, ignores document segmentation settings, and indexes question plus
  answer while returning the answer as chunk content.
- Workflow custom reply nodes render Jinja2 templates in a sandboxed,
  resource-limited subprocess (`infra/runtime/workflow_templates.py`), offloaded
  via `asyncio.to_thread`; syntax inspection avoids constant evaluation,
  undefined variables fail the node, and reference-only replies stringify one
  selected upstream field. Linux enforces `RLIMIT_AS`/`RLIMIT_CPU`, Darwin
  restricts syntax to a non-amplifying subset, and Windows fails closed via a
  Job Object memory limit.
- Agent settings declare personal integrations by provider and allowed
  operations, independently of installation. Workspace publications share
  the operation contracts only. Keep the publisher as the Run executor,
  but dispatch personal tools using the authenticated consumer's connection
  and recheck ownership and scope. Only the caller in a top-level console
  draft or signed-in published chat may answer `connect_integration`.
  Bind the answer to the question and Run. Reuse one verified grant for the
  same Agent, account generation and provider definition when it covers all
  requested operations. Never combine grants or expand the Run's operations.
  Keep the original scope hash for pinned schedules. API keys,
  embeds, Workflows and delegated Runs cannot use these integrations.
  Keep personal conversations out of shared question analytics and hide
  their content from other users in management logs, including later turns.
  Migration `202612270001` adds Agent operation selections, consent records
  and pinned automation grants. Migration `202701010002` recovers verifiable
  operation lists. Unresolved grants still require an exact scope hash.
- Weixin iLink is an owner-only chat channel under Integrations. Bind one
  Agent per connection and resolve its current published version for each new
  Run. Pause on loss of access and resume without a QR login when access
  returns. Only an expired iLink login requires reauthorization. Keep encrypted
  credentials, cursor and pending replies in `weixin_channels` under a database lease.
  The API listener accepts only the owner's direct messages. Reserve `wx:`
  conversations for this channel, with approvals and questions answered on
  the web. Reuse only the channel owner's existing consent to the published
  Agent's declared integration operations, including writes. Recheck the
  binding and Run version at dispatch and before delivery. Retire superseded
  Runs without replaying their inputs or replies. Preserve mandatory approvals.
  Keep new account authorization, automations, long-term memory and subagents
  disabled for these Runs. See `docs/INTEGRATIONS.md`.
- The personal mailbox integration uses native IMAP/SMTP over verified TLS on
  public destinations only. Keep mailbox credentials out of system SMTP, model
  inputs, CLI jobs and logs. Require the owner's
  explicit approval on every write, including in full access mode. Keep private
  Agent publications separate from unpublished mailbox schedule snapshots.
  Neither may be shared with the workspace or used by API keys, embeds,
  webhooks, Workflows or delegated Runs.
  See `docs/INTEGRATIONS.md` and `docs/AUTOMATIONS.md`.
- Personal Dida, Feishu, Tencent Meeting, GitHub and Notion integrations require OpenSandbox
  for installation, catalog updates and business calls. Use isolated, single-use
  guests with fixed commands and per-action network domains. Only a credential-free
  install can populate the private, verified CLI cache shared by version and
  Linux architecture. Keep account data out of that cache, Bash, Skills,
  logs and tool results. Deliver credentials once to a verified CLI job
  after the final network and connection checks. Use the existing invocation
  ledger. Instruction-only integration Skills grant no access. See
  `docs/INTEGRATIONS.md` for upgrade requirements.
- Feishu chat is separately authorized for the connected owner. The API
  lifespan runs one leased bot WebSocket per binding. Keep application
  credentials separate from personal CLI calls. Only owner text and opted-in
  owner group mentions may trigger a published Agent, restricted to model and
  knowledge. Persist the Run and pending reply atomically. Recheck access,
  binding and publication version before delivery. Revalidate protocol helpers
  and concurrent connections when upgrading the pinned `lark-channel-sdk`.
- MCP tools use workspace-scoped Streamable HTTP or legacy SSE Server
  registrations owned and managed by their creator (local stdio MCP is retired;
  historical stdio rows stay disabled with their stored credentials cleared
  and cannot refresh, re-enable, bind, or run, though users may still list and
  delete them). Workspace/global admins have no implicit access to another user's
  MCP configuration or custom Skill; explicit view/use grants never confer
  configuration management. Custom MCP, Tool source, and Skill names are unique
  per creator within a workspace; system Tool source names remain unique per
  workspace. Remote Bearer tokens are
  encrypted; remote endpoints may use HTTP or HTTPS, while private and loopback
  addresses require `MCP_ALLOW_PRIVATE_NETWORKS=true`.
  MCP responses preserve content blocks, structured content and metadata.
  Agent MCP timeouts and optional owner-reviewed read grants are frozen per
  tool version in `application_snapshot.mcp_calls`. Only full-access chats may
  delegate these grants. Recheck them before dispatch. See `docs/MCP.md`.
  Within a Run, remote Streamable HTTP sessions with matching transport timeouts
  are reused per worker process and closed when the Run ends or idles for 60
  seconds. Only a call that may have
  reached the server marks a side-effecting Tool uncertain; connection or
  start-up failures are confirmed failures. MCP results up to 2 MiB retain
  their complete JSON in `tool_invocations.full_result` when larger than the
  24 KiB context limit; the preview includes a Run-scoped `result_id` for
  `read_tool_result` character-range reads. Larger results keep an explicit
  prefix-only notice rather than failing an already executed call.
- `frontend/` is a Next.js (App Router) + TypeScript app using Bun, shadcn/ui,
  and Tailwind CSS. Pages live under the `src/app/` route groups `(auth)`,
  `(platform)`, `(dashboard)`, and `(public)` (member chat, API docs and
  opt-in embedded chat). Only `/embed/[id]` permits approved cross-origin
  framing via `src/proxy.ts`. Keep embed credentials separate from login
  and API credentials. Shared components live in `src/components/`,
  providers in `src/contexts/`, trilingual dictionaries in `src/i18n/`, and
  feature API modules in `src/lib/api/`.
- Agent file cards preview HTML, Markdown, text and source files, JSON, CSV/TSV,
  images, Mermaid diagrams, ZIP listings, PDF, DOCX, XLSX, and PPTX in a
  right-side panel. Keep generated markup and documents in opaque sandboxed iframes;
  never grant `allow-same-origin`, mount document HTML in the host, or send
  signed download tokens to the viewer. Markdown, image, diagram, PDF and Office
  dependencies load from the public `/file-preview/` asset directory only, with
  scoped anonymous CORS.
  `frontend/scripts/build-file-preview.ts` generates that gitignored directory
  before `bun run dev` and `bun run build`; after viewer-only edits during
  development, run `bun run build:file-preview`. The application image's
  existing `public/` copy includes these assets.
- Every new user-navigable frontend page must have a stable App Router entry
  under `frontend/src/app/`; do not leave navigation-level views only in component
  state. Dialogs and responsive panels remain component states unless they are
  intentionally promoted to pages.
- Appearance uses two orthogonal client-side axes: the light/dark/system mode and
  the color palette. Both persist in local storage, apply to `<html>`, and are
  bootstrapped before paint by the root layout script. A palette is a
  `[data-palette]` token block in `frontend/src/app/globals.css` plus a matching
  entry in `frontend/src/lib/theme-options.ts`; it overrides the neutral tokens
  once per color scheme, and the dark selector also matches nested elements so a
  menu can preview a palette that is not active. Theme settings render each
  palette swatch by nesting `data-palette` and reading that palette's own
  tokens instead of hand-drawn colors, so adding a palette needs no swatch
  styling. Do not express a palette with `light-dark()`: a custom property
  carrying it does not resolve when a utility substitutes the value. The
  browser chrome color is written by that bootstrap script and kept in sync by
  the theme provider; do not declare
  `viewport.themeColor`, because a metadata color cannot see the palette and
  React re-applies it after hydration, overwriting the palette-aware value.
  The density, layout, radius, font, sidebar, and content-width axes each
  override `[data-*]` variables in `frontend/src/app/globals.css`; keep a new
  axis on its own variables so two settings cannot silently replace each other.
- `sandbox/` builds the independent OpenSandbox execution image, not a local
  service. Guest code and in-image checks live under `sandbox/runtime/`,
  bundled guides under `sandbox/skills/`, and regression suites under
  `sandbox/tests/`; `python -m sandbox.tests` remains the suite entry point.
  `runtime/job.py` accepts bounded JSON jobs for artifact
  rendering, pinned Python/JavaScript Skill scripts and bash commands; it adds
  program/file/output/time limits inside the platform's container/VM boundary.
  The base image includes Node.js/npm/npx, locked tools under `runtime/node/`
  (pnpm, tsx and TypeScript), SQLite, archive and shell tools,
  python-docx, PyMuPDF, openpyxl, python-pptx, pandas, Pillow, MarkItDown, SciPy,
  DuckDB, Matplotlib, Seaborn, Plotly, headless LibreOffice, Liberation Sans and Noto CJK.
  All Runs use one execution image. Bash and its children inherit soft and
  hard file descriptor limits of 128. Standalone script jobs and artifact
  checks retain their limits of 64.
  Under a bounded PID cgroup the supervisor counts
  guest tasks to avoid cross-container UID interference. Other environments
  retain the per-UID fallback. `nexaflow-env` lists tools. `nexaflow-process` and
  `nexaflow-preview` are scoped to one command. `nexaflow-snapshot` saves local
  directories for the guest lifetime. Run guests never receive business secrets
  or mounts. Only dedicated integration guests receive the account material
  required for the selected CLI. `app/ports/execution.py` and the OpenSandbox adapter own
  authenticated lifecycle, UID 65532 execution, bounded I/O, destruction and
  native TTL cleanup. `execution_sessions` persists Run guests, staged packages
  and dependency locks. Renderers and Skill scripts share that
  guest; short holders check Run ownership, fence old workers and stop stale
  processes before takeover. TTL follows the Run deadline plus 60 seconds;
  terminal/cancelled Runs close guests and Beat reconciles cleanup and orphans.
  After two idle minutes in approval, input, child or model admission waits,
  Beat may reclaim an unheld guest with no dependency locks. The image verifier
  and the persisted file checkpoint must agree. Recheck the Run and guest under
  lock before closing. A resumed Run acquires fresh capacity on its original
  host and keeps its deadline. For unsaved files or installed dependencies,
  persist pause intent under a lease, pause the guest and retain capacity
  and TTL. The next holder confirms state and resumes the original guest.
  Bash's trusted guest supervisor remains root solely for UID process cleanup
  and immutable exports; model commands run as UID 65532. Authorized Skills
  mount read-only under `/skills/`, logs are bounded to 30 KiB, and generated
  files stream through the execution port into the shared artifact store.
  Effective `dns+nft` default-deny policy is required before
  staging code or secrets. Private and metadata ranges stay denied. The
  dependency installers request deployment-approved package registries.
  Dependency installations and project plan restoration require approval for
  each step. Persist verified environment locks in `agent_projects`, never
  credentials or guest state. `network_bash` requires approval unless a top-level
  interactive Run has full access and the administrator explicitly allows
  every requested domain. Deployment limits and live deny rules take precedence.
  Command network access defaults off and grants exact public domains for one
  command only. See `docs/EXECUTION_HOSTS.md`.
  Send bounded live command tails only to the console through Redis.
  `OPENSANDBOX_MAX_SANDBOXES` bounds live sandboxes across workers through
  Redis slots that expire with each sandbox's native TTL; exhausted capacity
  raises `ExecutionBusy`, which callers map to `ToolAdapterBusy` so the
  invocation is requeued rather than failed. `ExecutionNotStarted` means no
  program ran, so callers may treat it as a confirmed failure.
  The SDK Redis warm pool defaults off; its total idle size is deducted from
  host capacity. Each Run reserves a single container slot when execution is
  needed, while public/API consumers may hold at most two concurrent guests
  across Runs. Resource profiles use provisional sizes pending Kata calibration.
  Built-in `documents`, `pdf`, `pptx`, `spreadsheets` and `skill-creator`
  guides live under `sandbox/skills`. The app creation UI preselects the four
  available document guides for new Agents. Skill Creator is implicit in new
  sandbox-enabled Agent Runs when authorized and stays out of the Agent picker
  and manual bindings. All five Tools accept only `{}`
  and return version-pinned instructions; Agent bash performs file operations
  through the existing execution port and artifact ledger. They are not
  Workflow-callable; Workflows use authorized MCP Tools or Agent nodes for file work.
  Standalone Python Tools and Python Code nodes are removed. Helpers
  inspect packages, preview Office files and PDFs, and validate importable Skill drafts.
  Shared offline authoring helpers live in `sandbox/skills/office_design`.
  Keep file guides within 12,000 UTF-8 bytes and sync `frontend/src/lib/builtin-skill-docs.ts`.
  Do not impose fixed PPT layouts or palettes. The old PPT layout/PPTD/WASM
  implementation is removed; DOCX/PDF/XLSX renderers only serve frozen legacy
  contracts. Guides and package contents never grant capabilities or permissions.
  Workspace Skills are immutable schema-v2 SKILL.md/file bundles with lazy
  loading, live ACL checks and unified-ledger script execution. They cannot
  clamp an entire Run's budgets or grant tools themselves. Their scripts may
  request exact-version PyPI/npm dependencies only through the per-call-approved
  built-in installer. Installation runs in the Run-private OpenSandbox session,
  with temporary deployment-allowlisted registry egress, Python binary wheels,
  npm lifecycle scripts disabled, bounded storage and a recorded environment
  lock; Skill uploads cannot supply setup commands or dependency files.
  Recorded dependency locks skip installation on ordinary reconnects and are
  replayed only when the guest is rebuilt. `load_skill` activates an already
  authorized script runner for Python/JavaScript Skills and returns a safe
  `/skills/` path when the Run includes bash. Bash is an implicit Agent core
  capability injected into new Run snapshots only when OpenSandbox execution is
  configured (`settings.execution_enabled`), hidden from Tool catalogs,
  pickers and manual Agent bindings, and always active when authorized in the
  frozen catalog; historical frozen Runs retain their frozen loadout, budgets,
  and deadlines across sandbox toggles. Console command execution records remain
  visible. Fixed
  renderer dependencies remain baked into the locked execution image.
  Keep the runtime independent from `backend/app/`.
- `docs/` stores project planning and product/engineering documentation.
- Root `docker-compose.yml` holds the deployment topology; `deploy/` holds the unified application Dockerfile used by `app` and `migrate`, the standalone sandbox Dockerfile, the custom PostgreSQL Dockerfile, and Nginx examples. The combined `app` container drops all capabilities and retains default AppArmor/seccomp plus `no-new-privileges`; there is no Docker socket, execution runtime or sandbox volume in business containers. Its supervisor stops all process groups if any service exits and forwards shutdown signals; health checks cover both API and frontend. Keep `api`/`frontend` network aliases for published Next.js proxy rewrites and Nginx examples. The frontend child receives only its own runtime environment, without backend credentials.
- Root `docker-compose.yml` selects ordinary Docker + dns+nft for default
  single-host deployment. Only the required OpenSandbox control plane mounts
  the Docker socket. `deploy/opensandbox/configure.py` remains the optional dedicated Kata generator and never automatically falls back from Kata. `deploy/dockerfiles/sandbox.Dockerfile` builds the execution image independently from the business image. Local development renders the same root Compose and applies private infrastructure settings in memory before passing JSON on stdin; preserve the previous local project/container names and `deploy/data` mounts.
  Production still requires an immutable execution reference in the backend's
  `OPENSANDBOX_IMAGE` setting. See `docs/DEPLOYMENT.md`. Agent runs freeze the
  non-secret image/network fingerprint so retries cannot silently switch it.
  `scripts/setup-hooks.sh` enables the repository Git hooks.
- Use `rg` / `rg --files` for code search. Do not invent project commands;
  inspect local scripts first.

## 3. Implementation

- Treat an end-to-end MVP feature as a production slice, not a throwaway demo:
  evaluate the data model, backend behavior, authorization and tenant isolation,
  frontend behavior, validation and error states, checks, and deployment impact
  that are actually affected. Do not implement unaffected layers merely to
  complete this checklist. If the requested slice cannot be production-safe
  without an unrequested foundation, surface that decision instead of shipping
  a knowingly unsafe workaround.
- Fix the root cause at the narrowest shared boundary; check callers before
  patching.
- Reuse existing helpers and patterns before adding new code or dependencies.
- File size is a soft signal, not a hard rule: prefer focused files, and
  split when a file grows long enough that a clear module or component
  boundary exists; avoid very large source files unless they are generated or
  mostly static data.
- Prefer pure functions for reusable transformations; keep side effects at
  workflow edges.

### Trilingual i18n

- Every user-facing string must go through `t()` from `@/i18n` — never
  hardcode Chinese text in components or utilities.
- New UI copy must be added to all three dictionaries (`zhHans`, `zhHant`,
  `en`) in the same change; the dictionaries are type-checked to stay in
  sync, so missing keys fail the build.
- Applies to components, hooks, utilities, labels, aria-labels, and
  notification messages.

## 4. Subagents

Subagents are optional. Use them only when broad work splits into independent,
non-overlapping objectives and delegation materially helps. Work directly when
the task is targeted or sequential. Keep delegated exploration read-only unless
implementation is explicitly assigned, never assign overlapping edits, and
verify material findings against the cited files and lines before relying on
them.

## 5. Planning

- Use a short plan before editing for multi-step, cross-module, uncertain, or
  high-risk work. Simple, low-risk changes do not need one.
- State the goal, scope, non-goals, acceptance criteria, and validation at the
  level needed for the task; include risks and a rollback path only when they
  are material.
- A plan is not an approval gate. Continue the authorized work after stating it
  unless missing information materially changes the result or the next step
  exceeds the user's authority grant.
- If implementation would materially change user-visible scope, public
  behavior, risk, or cost beyond the request, stop and request direction.

## 6. Workflow

- `main` is protected: every change lands via a pull request; direct pushes
  are rejected.
- When the user asks for a standalone branch or PR-ready delivery, start from an
  up-to-date `main` on a short-lived branch when doing so will not disturb
  existing work. For an in-place local task, keep the current branch and
  preserve uncommitted changes. Do not add Codex-specific branch prefixes or
  markers.
- Commit messages follow Conventional Commits (`<type>(<scope>): <summary>`),
  matching the PR title style, so history stays readable.
- When the user has requested the external delivery steps, push the branch,
  open a PR (title and description per Pull Request Guidelines), wait for CI,
  then merge with a merge commit and delete the branch. Pushing, opening or
  updating a PR, merging, tagging, and deleting remote branches remain external
  writes and require the confirmation or authority specified by the applicable
  global rules.
- Before an authorized merge, sync `main` into the branch and resolve conflicts.

## 7. Pull Request Guidelines

These guidelines apply when preparing or creating a PR; they do not require
every local task to create one.

### PR Title Format

Use a Conventional Commits style title in English:

```text
<type>(<scope>): <summary>
```

Use these types: `feat`, `fix`, `docs`, `style`, `refactor`, `perf`, `test`,
`build`, `ci`, `chore`, `revert`. Omit the `scope` when the affected area is
unclear.

Rules:

- Lowercase `type` and `scope`; keep the summary short, specific, and
  action-oriented.
- Do not end the title with a period.
- For breaking changes, add `!` after the type or scope.

Examples:

```text
feat(knowledge): support re-segment options
fix(web): keep dropdowns open on trigger click
docs(readme): update deployment steps
```

### PR Description Template

Use the template below. Fill every section with facts grounded in the actual
change: explain what changed and why the approach works based on your
understanding of the code, not by pasting unedited output. If verification was
not run, say so plainly; if risk is low, state the reason. For multi-commit
PRs, group the change log per commit or per module.

```markdown
## 背景

说明为什么需要这个改动，以及为什么这样改能生效（基于对代码逻辑的理解）。

## 变更类型

- [ ] 🐛 Bug 修复 (Bug fix) - 请关联对应 Issue，避免将设计取舍或预期不一致直接归类为 bug
- [ ] ✨ 新功能 (New feature)
- [ ] ⚡ 性能优化 / 重构 (Refactor)
- [ ] 📝 文档更新 (Documentation)

## 改动内容

- 逐项说明改了什么、为什么；跨模块改动按模块分条。

## 验证方式

- [ ] 本地测试通过（列出实际运行的套件/命令与结果）
- [ ] 相关页面/接口已验证（附截图、关键日志或测试报告）
- [ ] 无需验证，原因：
- [ ] 已知未过/未验证项：如实列出，不隐含为通过

## 风险与影响

说明可能影响的模块、兼容性、回滚方式；风险低时写明原因。

## 关联信息

关联 issue、需求、缺陷或上下游 PR。
```

### Release Tag Naming

For an authorized release, use Semantic Versioning:
`v<major>.<minor>.<patch>`, with `-alpha.N` /
`-beta.N` / `-rc.N` suffixes for prereleases. Prefer annotated tags:

```bash
git tag -a v1.2.3 -m "Release v1.2.3"
git push origin v1.2.3
```

## 8. Validation

For code or configuration changes, run the smallest relevant checks first and
broaden only when the affected surface or risk is broad. Documentation-only or
instruction-only changes normally need Markdown/diff inspection rather than
product test suites, unless they change documented commands or executable
examples.

- `frontend/` code or configuration changes: use the smallest relevant Bun
  script from `frontend/package.json` (typecheck, lint, test, build as
  applicable). `bun run typecheck` uses TypeScript 7 and `bun run lint` uses
  Oxlint with `frontend/.oxlintrc.json`. The full test suite runs as
  `bun test --parallel` (per-file isolation is required: happy-dom state leaks
  between files in serial mode). DOM-level page tests use the happy-dom
  preload in `frontend/bunfig.toml` and helpers in `frontend/tests/helpers/dom.tsx`;
  new DOM test files keep the existing `/* @jsxImportSource react */` header;
  Next.js 16 configures `tsconfig.json` with the `react-jsx` runtime.
- `backend/` Python changes: use the project's Python tooling. Run `compileall`
  over the touched packages, then run the affected suite from `backend/` with
  `uv run python -m tests.<suite>` (agents.agents, agents.unit, agents.evaluation, agents.evaluation_files,
  agents.harness, agents.harness_efficiency, agents.chat, agents.replay, agents.subagents, agents.reliability, agents.admission, agents.agent_access,
  agents.embed_settings, agents.embed_runtime, agents.chat_completions, agents.responses,
  agents.openai_files, agents.api_memory, agents.personal_integrations,
  agents.openai_streaming, agents.response_approvals, agents.transfer,
  agents.agent_services_coverage, agents.agent_runtime_coverage, workflows.workflows,
  workflows.unit, workflows.control_flow, workflows.workflow_run_coverage, workflows.workflow_node_coverage,
  knowledge.knowledge, knowledge.unit, knowledge.graph_removal,
  knowledge.organization, knowledge.move, knowledge.pagination, knowledge.batch_indexing,
  knowledge.knowledge_domain_coverage,
  knowledge.knowledge_api_coverage, tools.tools, tools.unit, tools.shell_unit,
  tools.integrations, tools.integration_providers, tools.cli, tools.feishu, tools.feishu_chat,
  tools.dida, tools.github, tools.notion, tools.tencent_meeting, tools.mailbox,
  tools.mailbox_transport, tools.weixin, artifacts.conversations, identity.identity,
  identity.enterprise_identity, identity.email, identity.smtp,
  platform.workspaces, platform.unit, platform.workspace_admin_coverage,
  platform.teams, platform.system_governance, platform.resource_folders,
  models.llm, models.unit, infra.infra_unit_coverage, infra.unit, infra.blocking_io, infra.logger,
  infra.mcp_transports, infra.architecture, execution.unit, execution.optional_sandbox, execution.cli_cache,
  execution.sessions, execution.probe_unit,
  agent_skills.unit, agent_skills.api, smoke.test_main). For migration changes,
  run Alembic against the target database or a temporary explicit test
  database. PostgreSQL CI also runs `uv run python -m alembic check` on a
  fresh migrated database. Schema regressions use `tests.memories.migration`,
  `tests.infra.duplicate_indexes` and `tests.agents.event_id_migration` (the
  PostgreSQL case requires an isolated `NEXAFLOW_TEST_DATABASE_URL`).
  For Celery wiring changes, verify the expected tasks register on
  `celery_app`.
  Run `uv run python -m tests.infra.blocking_io` for async I/O changes to
  uploads, model connections, MCP or sandbox execution. Keep Blockbuster in
  this standalone test process because it patches process-wide functions.
  Run `tests.tools.integration_concurrency` and `tests.knowledge.postgres` only
  with an explicitly isolated, migrated PostgreSQL database in
  `NEXAFLOW_TEST_DATABASE_URL`. The knowledge suite exercises the deployed
  `pg_search` extension through the Agent tool.
  Storage contracts run with `tests.infra.object_storage`; optional live S3
  uses explicit `NEXAFLOW_TEST_S3_*` settings. `tests.governance.tokens`
  uses SQLite by default, or explicitly isolated `NEXAFLOW_TEST_DATABASE_URL`
  for PostgreSQL concurrency. Migration and reconciliation scripts are read-only
  unless invoked with `--copy` / `--apply`; never target production in tests.
- Compose changes: run root `docker compose config --quiet`, verify
  `docker compose config --images`, and check for `opensandbox` in
  `docker compose config --services`. Render the local infrastructure configuration
  returned by `scripts.dev.infrastructure_configuration` on Compose stdin too.
  Development tooling changes run
  `uv run --project backend python -m unittest scripts.dev_test scripts.compose_test scripts.release_test scripts.qa_test`
  from root. The deployment tests validate the split-container Compose
  topology, credential isolation, worker roles, timezone, and OpenSandbox
  config consistency. `scripts.dev_test.WorkerReloadTests` exercises local
  reloads with a temporary worker and no external services.
  Test visual comparisons with `uv run --project sandbox --locked python -m unittest scripts.qa_visual_test`.
  Use the isolated browser API and test Redis for `cd frontend && bun run test:e2e`.
  `scripts.qa_install` runs only on disposable hosted Linux runners.
  `scripts.qa_model` and the Quality qualification workflow create billable
  Runs on staging. They require separate authorization and an explicit budget.
  Keep scheduled QA and production monitoring disabled until configured.
  For backend development reload changes, also run
  `uv run python -m tests.smoke.test_main` from `backend/` with test Redis
  available to check that idle message streams finish during shutdown.
  Build an image only when its build inputs or wiring changed. When the unified
  application image or sandbox wiring changes, also run the `sandbox-runtime`
  direct container checks and `tests.execution.opensandbox_smoke` against an
  explicit isolated OpenSandbox test server. Verify effective dns+nft filtering,
  timeout, package isolation and cleanup; production VM isolation must also be
  validated on Linux/Kata, not inferred from a local ordinary-Docker smoke.
- For execution-plane compatibility checks, run
  `uv run python -m tests.execution.opensandbox_probe --url "$OPENSANDBOX_URL" --image "$OPENSANDBOX_IMAGE"`
  from `backend/` on an isolated execution host with the control-plane key and
  `OPENSANDBOX_PROBE_REDIS_URL` in its private environment. The probe verifies
  actual Docker runtime, reconnect/renew, proxy streaming, SDK shared pool,
  metadata filtering, filesystem behavior and cleanup. Its explicit
  `--allow-development` mode does not establish Kata/VM isolation. The user
  deferred the Kata test environment on 2026-10-14; production VM and resource
  calibration remain pending. See `deploy/opensandbox/README.md` for the check
  procedure and `docs/EXECUTION_HOSTS.md` for placement and capacity boundaries.
  For a four-guest concurrency check, run
  `uv run python -m tests.execution.opensandbox_load --url "$OPENSANDBOX_URL" --image "$OPENSANDBOX_IMAGE" --redis-url "$NEXAFLOW_TEST_REDIS_URL"`
  from `backend/` against an isolated test server and an empty test Redis
  database, with `OPENSANDBOX_API_KEY` in the private environment.
- Run full coverage only for coverage work, release/CI validation, or changes
  broad enough to put a repository gate at risk. Do not claim a percentage
  unless it was measured in the current task. The configured gates and commands
  are:
  - Backend: `make coverage` / `backend/scripts/coverage.sh` — both use the
    cross-platform `backend/scripts/coverage.py` runner to execute all suites
    in parallel (each with an isolated `KNOWLEDGE_STORAGE_DIR`), trace TestClient
    threads and SQLAlchemy greenlets, and merge with coverage.py; the gate is
    97% with two decimal places. The offline Agent gate runs `tests.agents.evaluation` and
    `tests.agents.evaluation_files`. Run `uv run python -m tests.agents.replay`
    to verify recorded model requests and FastAPI SSE events offline. Its
    explicit `--record` mode calls a provider and requires separate authorization.
    For live task quality and delivery metrics,
    see `docs/AGENT_EVALUATION.md` and `uv run python -m scripts.agent_eval --help`.
    Run the layer/module guard through
    `uv run python scripts/dependency_matrix.py --check` (also exercised by
    `tests.infra.architecture`, including analyzer regression fixtures, public
    interface resolution and application/domain cycle checks).
  - Execution image: `uv run --project sandbox python -m sandbox.tests` and
    `sandbox/run_coverage.sh` measure the job protocol (excluding test code).
    Renderer quality, child-process resource limits, cgroups and VM/network
    isolation are verified behaviorally by direct image and live OpenSandbox
    checks, not inferred from the host coverage tracer. Image builds, self-checks
    and live smoke run the same `runtime/renderer_checks/design.py` Chinese file probe.
  - Frontend: `frontend/scripts/coverage.sh` — runs `bun test --isolate
    --coverage` (serial + per-file fresh globals; bun's parallel-worker lcov
    aggregation under-reports and inflates the line denominator); the gate is
    99%.

## 9. Keeping This File Current

- Update this file in the same change only when repository structure,
  build/test commands, dependencies, or conventions change in a way that makes
  an instruction here stale.
- If a top-level directory is added, removed, or repurposed, update
  `Project Notes`.
- If scripts or tooling change, update `Validation`.
