# OpenSandbox execution host

The root `docker-compose.yml` includes a required OpenSandbox control plane.
Generate a private key with `openssl rand -hex 32` and set it in
`x-settings.sandbox-api-key`. The YAML anchor shares the key with the backend
services. No OpenSandbox account is required. Set the other credentials and the
website origin as described in the [configuration guide](../../docs/DEPLOYMENT.md#单机安装).
Run `docker compose pull` and `docker compose up -d --wait` for the full stack.
The control plane waits for the three image preloads. Its health check requires
an authenticated response from `GET /v1/sandboxes` before migrations, the API
and both workers can start. Empty keys and example placeholders block startup.
Only the control plane receives the Docker socket. Guests receive no business
mounts or backend credentials. [Integration CLI](../../docs/INTEGRATIONS.md)
jobs use separate short-lived guests with only the current user's scoped credentials.
The inline control-plane configuration explicitly selects ordinary Docker with
dns+nft filtering and versioned official auxiliary images. This shares the host
kernel. A dedicated Kata host is an optional stronger isolation boundary.

Do not give business containers a Docker socket or execute model programs
inside them. The Worker talks to an authenticated OpenSandbox
control plane. Legacy artifact renderers, Skill scripts and bash commands reuse a database-backed Run-private sandbox so
approved dependencies survive subsequent script calls; it is explicitly destroyed
when the Run reaches a terminal state and still has a native expiry as fallback.

## Pinned runtime

- Server: `opensandbox-server==1.3.1`.
- Backend SDK: `opensandbox==1.3.1` (locked in `backend/uv.lock`).
- The server, `opensandbox/execd` and `opensandbox/egress` use the
  `release-1.3.1` multi-architecture digests in [vendor-images.toml](../vendor-images.toml).
  The release renderer writes only their version tags to the Compose asset.
  Keep **`dns+nft`** mode and IPv6 disabled.
- Build the execution image separately from the business image:

```bash
docker build -f deploy/dockerfiles/sandbox.Dockerfile \
  -t nexaflow/execution:local .
```

The base image includes the [command toolchain](../../sandbox/README.md),
Python and Node.js with locked dependencies. Build, publish, pull and pin it
independently of the NexaFlow business image. OpenSandbox creates short-lived
execution containers from this image; the API and Worker never run its code
locally and never mount business data into it. Production must publish this image
through the normal authorized release process and set the backend's
`OPENSANDBOX_IMAGE` to an [immutable reference](../../docs/DEPLOYMENT.md#3-https网络与执行隔离).
Skill uploads cannot select an image, mount a host directory, provide setup
commands or execute `requirements.txt`/`package.json` installation. An Agent may
request exact-version PyPI or npm packages through the built-in dependency
installer. Every request is recorded in the unified Tool ledger and requires user
approval; Python source builds and npm lifecycle scripts are disabled. Bake fixed
renderer dependencies into a versioned execution image.

All Runs use the same base image and pin the image and network policy at
creation. Bash commands have soft and hard file descriptor limits of 128.
Child processes inherit both limits. Standalone script jobs and artifact
checks have a limit of 64.

## Optional dedicated Linux/Kata host

Install Docker and configure the `kata-runtime` runtime on the **execution
host** first. The generated configuration requires Kata; missing Kata fails
creation rather than falling back to runc. Keep the OpenSandbox control plane
private and authenticated. Its API key grants execution-host control, not a
workspace permission; never expose it to browsers, MCP children or Skill code.

Set `OPENSANDBOX_API_KEY` securely in the execution-host environment. Do not copy
the business `.env` to this host. Keep `deploy/vendor-images.toml` alongside
the `deploy/opensandbox/` directory when copying the generator. Use Python
3.11 or newer to generate the private configuration. The script starts no services.

```bash
python3 deploy/opensandbox/configure.py --state-dir /var/lib/nexaflow-opensandbox
uv tool run --from opensandbox-server==1.3.1 opensandbox-server \
  --config /var/lib/nexaflow-opensandbox/server.toml
```

Use an operator-owned directory with mode `0700`; generated `server.toml` has
mode `0600` and is never overwritten. The server binds loopback by default.
Expose it to the business network through a private TLS reverse proxy/firewall,
including the server-proxy routes; do not expose raw sandbox ports publicly.
Persist its SQLite metadata directory across server restarts so native expiry
recovery can reconcile unfinished executions. No business mounts or inherited
business environment are configured.

On a developer machine without Kata, `configure.py --development` is an explicit
ordinary-Docker profile for functionality checks, **not production isolation**.
It retains network filtering and process limits. Kata behavior still requires a
separate Linux/Kata validation; local Docker checks do not establish VM isolation.
Run `make dev` at the repository root for source development. It manages the
local execution image, private development configuration and control plane by
default, including when an older `.env` has a blank URL. An existing external
`OPENSANDBOX_URL` or `OPENSANDBOX_HOSTS` takes precedence. `make dev-sandbox`
remains an alias. Reserve `scripts/dev.py --no-sandbox` for isolated tests.
Use the manual commands above for a dedicated execution host or diagnostics.
Generated development configurations use Docker host ports 20000–29999 to
reduce collisions with ephemeral client ports. The next `make dev` adds this
range to older generated defaults and updates the previous default execd
and egress images.
It preserves operator-managed configurations, explicit port bounds and custom
images. Restart a reused control plane to load the updated configuration.

Before starting local OpenSandbox, `make dev` checks the default execd and
egress images by digest and pulls only missing ones. It adds short local
tags such as `opensandbox/execd:1.3.1` without replacing existing tags.
A failed pull stops startup before migrations. Custom images and external
execution hosts skip this check.

## NexaFlow configuration

For container deployment, set these process variables in the root Compose
shared `x-backend-environment` and keep the control-plane key consistent with
`x-settings`. Host development uses the private root `.env` instead:

```dotenv
OPENSANDBOX_URL=https://execution.internal.example
OPENSANDBOX_API_KEY=<same private control-plane key>
OPENSANDBOX_IMAGE=<immutable execution image digest>
OPENSANDBOX_EGRESS_DOMAINS=
OPENSANDBOX_MAX_SANDBOXES=20
OPENSANDBOX_MAX_SANDBOXES_PER_CONSUMER=2
OPENSANDBOX_MAX_SANDBOXES_PER_WORKSPACE=2
ARTIFACT_SANDBOX_TIMEOUT_SECONDS=30
```

Production requires `OPENSANDBOX_MAX_SANDBOXES` to be a positive host limit and
`OPENSANDBOX_URL` to use `https`: the control-plane key travels with every
request. A loopback control plane or the private single-host Docker network may opt out of TLS with
`OPENSANDBOX_ALLOW_INSECURE_HTTP=1`.

The API/Worker must be able to reach this origin. Container `127.0.0.1` is not
the developer host: use a reachable private origin (for local Docker Desktop,
an explicitly bound development endpoint via `host.docker.internal`). Configure
the reverse proxy/listening address deliberately; do not bind the control plane
to all interfaces without network protection.

### Interactive command access

Ordinary bash, renderers and imported Skill scripts run offline.
The Skill and command dependency installers temporarily enable only their required
registry domains and restore default-deny before the next command. Enable
`pypi.org,files.pythonhosted.org` for Python installs and/or `registry.npmjs.org`
for Node installs in `OPENSANDBOX_EGRESS_DOMAINS`; leaving them out disables that
manager. `install_dependencies` works without a Skill, accepts pinned versions
and records locks for replay on guest replacement. For instance, specify
`{"manager":"node","packages":["is-number@7.0.0"]}` or
`{"manager":"python","packages":["boltons==24.1.0"]}`.

`OPENSANDBOX_COMMAND_NETWORK` defaults to `offline`. Set `allowlist` with
`OPENSANDBOX_COMMAND_DOMAINS` containing comma-separated exact lowercase domains,
or set `public` to allow requests for public domains beyond a deployment list.
In both modes `network_bash` requires a list of 1–8 exact public domains for
one command. The adapter verifies the effective policy and revokes the grant
before reuse. An unconfirmed revocation closes the guest. Network commands
require approval by default. Only top-level, full-access console or public
chats can skip a prompt, and only when the administrator has marked every
requested domain as always allowed in the Security Center. One denied domain
blocks the entire request, including dependency installations and integration
CLI jobs. These rules cannot expand the deployment's network permissions.
Command and Skill dependency installations always require explicit approval.
Interactive command tools are excluded from Workflow, API and automation Runs.

Requests always deny private, loopback ranges and metadata addresses. Guest-local
loopback remains usable for helper processes; it is not business-host loopback.

`dns`-only upstream mode does not block direct IP access. The adapter reads the
effective sidecar policy and refuses execution **before staging code/secrets**
unless `dns+nft`, default-deny and the private-range denies are active. Validate
this on the chosen execution host; do not substitute DNS filtering or gVisor
for this tested networking profile. The upstream nft NAT profile currently
requires a compatible Linux network stack.

The adapter reconciles the guest's allow list before each command: a rule left
behind by a worker that died is removed, and a missing rule is granted. A
leftover rule therefore no longer costs the Run its workspace, and the guest
still holds exactly the requested egress while the command runs.

Cold creation, command execution and cleanup share the caller's overall deadline.
Set Agent/Workflow tool deadlines to accommodate a cold sandbox; pre-pull the
locked images on the execution host. Before command dispatch, a timeout is a
confirmed failure. Once dispatched, a missing response is recorded as `uncertain`
in the unified Tool ledger, including when the outer Tool deadline expires.
Cleanup cannot replace a confirmed result, and an unconfirmed destroy retains
its capacity reservation until reconciliation or native expiry. Never silently
retry uncertain execution or MCP writes.

Set `OPENSANDBOX_MAX_SANDBOXES` in Compose's shared `x-backend-environment`
(or the private root `.env` for host development) to the number of live
sandboxes this host can carry. The single-host Compose starts with `4`.
Workers reserve a slot in Redis before creating a sandbox and free it after a
confirmed destroy. A slot left by a crashed worker expires with the sandbox's
native TTL. When a Run cannot obtain a slot, admission returns `ExecutionBusy`
and the invocation is requeued. No guest is created while Redis is unavailable.

Capacity is booked on three dimensions: the deployment-wide host limit, the
external consumer of a public or API Run
(`OPENSANDBOX_MAX_SANDBOXES_PER_CONSUMER`) and the workspace that owns the Run
(`OPENSANDBOX_MAX_SANDBOXES_PER_WORKSPACE`). The workspace bound applies to
console Runs as well, so one tenant cannot occupy the whole deployment.
`0` for the host limit keeps the previous unbounded behaviour and no Redis
dependency; production rejects it. A warm pool without a host limit is rejected
as well, because it would bypass capacity accounting entirely.

`OPENSANDBOX_WARM_POOL_SIZE` defaults to `0`. When enabled, the SDK's Redis-backed
pools share a deployment-wide idle quota across small/standard/heavy resources.
Each guest passes dns+nft verification before entering the pool and receives Run
labels on acquisition. Set the host limit above the pool size: on-demand capacity
is `OPENSANDBOX_MAX_SANDBOXES - OPENSANDBOX_WARM_POOL_SIZE`. Public/API consumers
also share a two-guest limit across concurrent Runs.

`execution_sessions` persists sandbox IDs, staged packages, dependency locks and
short command leases. A worker reconnects by ID; the command watchdog renews the
15-second holder every two seconds and checks the Run worker identity. On stale
takeover it stops the previous command's processes before starting work. Native
TTL follows the Run deadline plus 60 seconds. Terminal/cancelled Runs close their
guests; minute-level maintenance recovers expired, orphaned and pending cleanup.
Run cleanup atomically claims a 60-second database lease using the session's
holder fields. Once deletion is confirmed, the holder clears the sandbox ID
and keeps the session in `closing` until Redis acknowledges capacity release.
Maintenance retries interrupted releases without repeating the deletion.
Replacement attempts clear the previous ID when recording the create intent.
An unknown creation retains its slot until native expiry.
The caller waits at most 10 seconds within its remaining deadline, while the
background deletion has a 30-second limit. Maintenance can take over an expired
cleanup lease after a worker exits. Cleanup logs include the sandbox, host, Run,
stage, elapsed time and failure type. Direct lifecycle DELETE requests carry an
`X-Request-ID` that links to the control plane's Docker operation timings.
Standalone Tool tests keep using ephemeral guests; Run bash commands, artifact
renderers and pinned Skill scripts share a single Run execution guest.

### Guest recovery

Before bash runs, the adapter checks the authorized conversation and project
file lists against the guest's staged paths. It fetches only missing contents
in batches of up to 64 files and 5 MiB each under the same lease as the command.
Reconnecting to the same guest preserves edits. A new guest reloads saved files
before the command runs.

After two minutes without a command and two minutes waiting for approval,
input, a child Run or model admission, maintenance may reclaim an unheld
guest. The guest must have no installed dependency locks. The image's
`runtime/idle.py` compares the work and output files with the saved checkpoint
using a digest. Scratch data, unsupported file types, more than 128 files or
128 MiB, or an inconclusive check prevent eviction. Maintenance rechecks
the Run version, session and checkpoint under lock before closing it.
Resume requires fresh capacity on the same host. The original deadline holds.
When an installed dependency or unsaved state requires retaining the guest,
maintenance records pause intent under the session lease, then asks OpenSandbox
to pause it. The next holder verifies its state and resumes the same guest.
Native TTL, capacity reservation and Run deadline continue while paused.
If the guest is destroyed, only durable files and recorded installations can
be reconstructed. Local directory snapshots expire with the guest.

### Command limits

New Agent Runs automatically include bash, hidden from Tool catalogs and manual
bindings, and default to 36 turns, 64 tool calls and 900 seconds in total.
Each request has a 24-turn window. Follow-ups and up to two repair turns
consume the same frozen budget and deadline.
`AGENT_SHELL_MAX_TURNS`, `AGENT_SHELL_MAX_TOOL_CALLS` and
`AGENT_SHELL_RUN_TIMEOUT_SECONDS` are advanced deployment overrides. A command
may run for 1–300 seconds, returns nonzero exits/timeouts as ordinary results,
and streams up to eight generated files of 5 MiB each. Its trusted supervisor
stays root inside the guest to stop all UID 65532 processes after the command;
the model's shell and all of its descendants run as UID 65532. Authorized Skills
are root-owned read-only files under `/skills/`.

The default PID limit is 96 tasks per guest. Within that limit the supervisor
monitors up to 64 additional tasks for Bash and 32 for program jobs. Hosts
without a readable PID controller capped at 96 or lower use the per-UID
resource limit. That fallback can count tasks belonging to concurrent Docker
guests that share the same host UID.

Guest storage is bounded inside the guest: the shell workspace is capped at
512 MiB and 20 000 files, and a program that keeps growing it is stopped with
exit code 125 instead of filling the execution host. A Python or Skill job may
write at most 256 MiB and 8 192 files in its temporary directory. Export
directories are reclaimed once they fall outside a small retention window. The
execution host must still carry a filesystem quota for the guest data root:
these bounds limit one guest, not the host.

Resource sizes are provisional: small = 1 CPU / 512 MiB, standard = 1 CPU / 1 GiB,
heavy = 2 CPU / 2 GiB. A shared Run guest uses the largest profile required by
its frozen tools/Skills; standalone jobs select by task type. Production Kata
cold-start, memory and concurrency measurements remain pending. Local runc
functional validation does not establish those production characteristics.

## Validation

Local development and both release architectures use the same sandbox Dockerfile,
locked dependencies, Office scripts, Liberation Sans and Noto CJK. Each build
runs `runtime/renderer_checks/design.py` offline as UID 65532. It verifies
Chinese page rendering, editable chart values, Word body pagination, spreadsheet
formula caches, PDF extraction, contact sheets and standalone HTML script syntax.
The image self-check and live smoke rerun this probe. The latter uses a private
Run with shell and guide snapshots to select the standard resource profile.
Run the smoke on the exact candidate image on an isolated host of each target
architecture. Promote the tested image with the matching application version.
Host Python alone cannot establish font, pagination or guest parity.

```bash
uv run --project sandbox python -m sandbox.tests
bash sandbox/run_coverage.sh
docker run --rm --network none --read-only --user 65532:65532 \
  --cap-drop ALL --security-opt no-new-privileges:true --memory 512m --pids-limit 96 \
  --tmpfs /tmp:rw,nosuid,nodev,size=64m,mode=1777 \
  --entrypoint /opt/nexaflow/.venv/bin/python nexaflow/execution:local \
  -I /opt/nexaflow/self_check.py
cd backend
uv run python -m tests.execution.unit
uv run python -m tests.execution.opensandbox_smoke \
  --url http://127.0.0.1:8088 --image nexaflow/execution:local
```

The live smoke requires the control-plane key in the environment. It creates and
destroys only its tagged temporary sandboxes. Run it only against the intended
test server. Verify private/public/metadata rejection, read-only staged packages,
timeouts, output limits and native expiry/cancellation on the production runtime.
Add `--redis-url redis://127.0.0.1:<test-port>/0` only for an explicit isolated
Redis instance to test the SDK warm pool, deducted host capacity and visitor
limits. The smoke uses an isolated SQLite Run store rather than the business DB.

To check concurrency, use a dedicated test control plane with room for four
guests, a preloaded execution image and an empty isolated Redis database.
Set `OPENSANDBOX_API_KEY` privately and run from `backend/`.

```bash
uv run python -m tests.execution.opensandbox_load \
  --url "$OPENSANDBOX_URL" --image "$OPENSANDBOX_IMAGE" \
  --redis-url "$NEXAFLOW_TEST_REDIS_URL"
```

The test times three waves across four real guests with 64 small files each.
It checks reuse, admission of a fifth Run after a slot is released, and cleanup
of the test sessions and slots. These timings describe this fixture only.

For the remaining Tools redesign, run the phase-zero probe **on an isolated
execution host** with the locked execution, execd and egress images already
available. Set `OPENSANDBOX_URL`, `OPENSANDBOX_IMAGE`, `OPENSANDBOX_API_KEY` and
`OPENSANDBOX_PROBE_REDIS_URL` in the host's private environment, then run from
`backend/`:

```bash
uv run python -m tests.execution.opensandbox_probe \
  --url "$OPENSANDBOX_URL" --image "$OPENSANDBOX_IMAGE" \
  > /tmp/nexaflow-tools-phase0.json
```

The probe reads no business `.env` or database. It checks the sandbox's actual
Docker runtime before staging code, verifies effective dns+nft policy, measures
creation and the first command, reconnects by ID, renews, tests metadata filters
and filesystem writes, streams through the server proxy for 70 seconds, and
tests two SDK pool clients sharing a private Redis namespace. It cleans up only
its tagged sandboxes and Redis namespace and emits JSON without credentials.
`--allow-development` explicitly enables ordinary Docker functionality checks;
these reports always keep `phase_zero_complete=false`.

Server 1.3.1 strips `Authorization` and the control-plane API key from proxied
requests. Guest bridge authentication must use an application header such as
`X-NexaFlow-MCP-Token: Bearer <token>`, which the probe tests. Newly generated
server configuration caps sandbox TTL at 1860 seconds, covering
the maximum 1800-second Run budget plus 60 seconds. SDK pools explicitly use a
240-second idle timeout rather than the 24-hour default. Existing execution-host
configuration is operator-managed and is never rewritten automatically: raise
its TTL limit before enabling the longer shell budgets.
