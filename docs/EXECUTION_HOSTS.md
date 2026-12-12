# Execution host placement

The single-host Compose topology runs a required OpenSandbox control plane alongside the API, frontend, background Worker and Agent Worker. Migrations, the API and both Workers wait for authenticated control-plane readiness. Dedicated execution hosts can provide the same service in an operator-managed deployment. Optional `OPENSANDBOX_HOSTS` configures up to sixteen operator-owned control-plane origins. Agent Workers scale independently, while the background Worker keeps a single Beat. Each origin must represent an independent capacity domain; two URLs for the same underlying host would double-count its capacity and must not be registered. See [deployment](DEPLOYMENT.md) for the service topology.

Example advanced process configuration:

```json
[
  {"id":"east","url":"https://execution-east.example.com","api_key_env":"EXECUTION_EAST_KEY","max_sandboxes":4,"memory_budget_mib":4096,"cpu_budget":4},
  {"id":"west","url":"https://execution-west.example.com","api_key_env":"EXECUTION_WEST_KEY","max_sandboxes":4,"memory_budget_mib":4096,"cpu_budget":4}
]
```

The JSON contains credential environment references, not keys. Supply those variables privately to every API/Worker process that uses the execution plane. In Compose, explicitly add the catalog and referenced variables to the backend process environment; the root local-development `.env` is not automatically injected into deployment containers. Keep the same catalog across workers. The frontend receives none of these values. HTTP remains subject to the existing production TLS policy. Resource values above are illustrative limits, not calibrated capacity recommendations.

When `ENVIRONMENT=production` and `OPENSANDBOX_HOSTS` is set, API startup sends parallel authenticated `GET /v1/sandboxes?pageSize=1` requests with each host's own key. The first HTTP 200 with a valid list envelope allows startup and cancels outstanding requests. All probes share a three-second deadline. They ignore proxy environment variables, refuse redirects and read at most 64 KiB per response. If none succeeds, startup stops before bootstrap. Check the configured origins, key environment references, certificates and connectivity. This probe does not create guests or change placement. Default single-host Compose relies on its control-plane health check. Development and test API startup skip the fleet probe.

The first actual guest request chooses a host with low reserved occupancy and atomically admits the Run's resource reservation. PostgreSQL serializes host placement and persists it before any guest creation. Redis enforces host guest/CPU/memory limits, workspace round-robin admission and shared workspace/consumer quotas across all hosts. Each Run uses at most one concurrent execution guest on that selected host. The native guest TTL remains the Run deadline plus sixty seconds.

When a host has CPU or memory budgets, Redis chooses among requests that fit the remaining resources and tenant quotas. A heavy request keeps its queue position while smaller requests use available capacity. Eligible requests waiting at least 60 seconds take precedence in arrival order. This priority applies only when the requested resources are available. It does not reserve future capacity.

After two minutes of inactivity during a prolonged approval, input, child or model admission wait, maintenance can close a guest whose workspace matches its durable checkpoint. [Guest recovery](../deploy/opensandbox/README.md#guest-recovery) describes the checks. A confirmed close frees capacity while preserving the host binding. On resume, the Run must pass admission again on that host with its original deadline.

Unsaved workspace state and installed dependencies can require a native pause instead. Paused guests keep their reservation and native expiry. The next holder checks the actual guest state before resuming.

`execution_placements` records the selected host, control-plane fingerprint, frozen non-secret execution profile, resources and expiry. `execution_sessions` records the same host binding for each guest. The profile freezes the catalog, image and network policy, while credential rotation does not alter it. Reconnection, export reads and cleanup use the original host. Reusing a host ID for another origin is rejected. The adapter's in-memory capacity handles and orphan reconciliation are scoped to that control plane.

An unavailable or removed host cannot cause an existing Run to execute elsewhere. Unknown creates retain their reservation until confirmed cleanup or native expiry. A failed request never establishes that an external guest or command did not exist. This is explicit static placement with recovery, not transparent host failover or automatic host discovery. New-host health checks and live migration are not provided. Drain active Runs and guests before changing the host catalog or enabling it over a legacy single-host installation. Legacy rows without a host fingerprint are not guessed onto a fleet host.

Ephemeral jobs also persist creation reservations, including in single-host deployments. Redis loss reconstructs those reservations before admission. Confirmed destruction releases the ledger entry; uncertain creation keeps it until native TTL. Released ephemeral entries are pruned after one day. A capacity release sends a debounced Celery wake notification to the original waiting Runs/invocations. The wake does not reserve capacity, reset attempt/deadline budgets or bypass leases; the existing periodic recovery covers missed notifications. Cancellation removes obsolete queue entries.

Warm pools must remain disabled in fleet mode. Single-host warm-pool behavior is unchanged. CPU/memory profiles remain provisional, especially for Kata. Physical host failure, storage reliability and production load require deployment-specific validation; two local control planes do not establish those properties.

## Private project recovery

Each Run owns its guest. A long wait within a Run uses the idle close or native pause rules above. Completion and cancellation retire the guest. A later Run starts with a fresh guest on demand, so inactive projects consume no guest slots. Processes, writable package caches, shell state and network approvals never cross Run boundaries.

Project sources remain read-only. Saved work files in `/workspace/project` retain their existing conversation isolation and version checks. Within a user's public chat project, sibling conversations can restore the same dependency plan while keeping separate work files. An ungrouped public or console conversation uses its own private file tree. Moving a conversation changes which plan future Runs can see.

Migration `202612120005` adds `agent_projects.dependency_locks`. A successful owner-approved installer call saves exact Python or Node package specifications and the resulting environment digest with the invocation transaction. Plans are separated by command environment or pinned Skill version, bound to the workspace, Agent, access source, consumer, execution identity, file tree and frozen execution profile. The project keeps up to 8 KiB of plans. A stale writer, an incomplete replay or an oversized update leaves the previous plan intact.

A new top-level interactive Run receives only eligible plans. To recover one, the Agent requests the same ordered steps via `install_dependencies` or `install_skill_dependencies`. Every step needs fresh user approval and the current registry policy. A digest mismatch fails the installation and closes that Run's guest. Previously approved steps within the same Run still use normal session reconnect and rebuild behavior. Downgrading this migration removes saved project plans and preserves file versions.

## Validation

The SQLite suites `tests.projects.migration`, `tests.projects.chat` and `tests.projects.runtime` cover schema changes, private and shared project scope, approval, digest mismatch, concurrent writers and work file isolation. `tests.execution.sessions` covers the Run lease and idle guest lifecycle. These checks use a mocked execution platform for installs.

Redis and SQL suites cover sticky host placement, shared quotas, reconstruction after Redis loss, uncertain creation, cancellation and release notifications. `tests.execution.placement_smoke` additionally exercises real guests on two isolated OpenSandbox control planes, including reconnecting to the original host after a control-plane interruption. Local control planes do not establish physical multi-host reliability, Kata isolation or calibrated capacity.

Run Redis checks only against an explicitly isolated test instance:

```sh
cd backend
NEXAFLOW_TEST_REDIS_URL=redis://127.0.0.1:6379/15 uv run python -m tests.execution.reservations
NEXAFLOW_TEST_REDIS_URL=redis://127.0.0.1:6379/15 uv run python -m tests.execution.placement
NEXAFLOW_TEST_REDIS_URL=redis://127.0.0.1:6379/15 uv run python -m tests.execution.admissions
NEXAFLOW_TEST_REDIS_URL=redis://127.0.0.1:6379/15 uv run python -m tests.execution.load
uv run python -m tests.execution.wakeup
```

The PostgreSQL concurrency suite additionally requires `NEXAFLOW_TEST_DATABASE_URL=postgresql+psycopg://...` pointing at a separately migrated disposable database. Run it with `uv run python -m tests.execution.placement_postgres`; it creates and removes its own fixture rows. Never point these checks at business PostgreSQL or Redis.

Migration `202611160006` adds host binding and reservation records. Stop execution before downgrading; removing these records while guests remain can discard their accounting and cleanup identity.
