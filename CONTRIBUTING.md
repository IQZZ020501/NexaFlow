# Contributing to NexaFlow

Thanks for your interest in contributing to NexaFlow. Keep changes focused, tested, and aligned with the project architecture.

## Development Setup

Requirements: Docker, Docker Compose v2.23.1+, Python 3.11+ (3.14 recommended), [uv](https://docs.astral.sh/uv/), Node.js, Bun, and GNU Make.

Start the full local stack from the repository root:

```bash
make dev
```

- Web UI: <http://localhost:3000>
- API docs: <http://localhost:8000/docs>

## Workflow

1. Create a short-lived branch from an up-to-date `main` (direct pushes to `main` are disabled).
2. Keep commits and pull request titles in Conventional Commits format:

   ```text
   <type>(<scope>): <summary>
   ```

   Allowed types: `feat`, `fix`, `docs`, `style`, `refactor`, `perf`, `test`, `build`, `ci`, `chore`, `revert`. Do not end titles with a period.

3. Open a pull request against `main` and fill out the PR template accurately, including what you tested and any known gaps.

## Guidelines

- **Architecture**: Follow the layered modular monolith boundaries documented in [docs/MODULAR_MONOLITH.md](docs/MODULAR_MONOLITH.md) and enforced by `backend/scripts/dependency_matrix.py`.
- **Database**: Backend routes use async FastAPI with SQLAlchemy `AsyncSession`. Add Alembic migrations for schema changes; new indexes on large PostgreSQL tables use `postgresql_concurrently=True` in an autocommit block.
- **Trilingual UI**: All user-facing frontend strings go through `t()` and must be kept in sync across `frontend/src/i18n/zh-hans.ts`, `frontend/src/i18n/zh-hant.ts`, and `frontend/src/i18n/en.ts`.
- **Secrets**: Never commit `.env`, API keys, certificates, or populated production Compose files. Enable the repository pre-commit hook with `./scripts/setup-hooks.sh`.

For detailed module rules and test suites, see [AGENTS.md](AGENTS.md).

## Running Checks

Run the smallest checks covering your changes before opening a pull request:

```bash
# Backend (from backend/)
uv run python -m tests.infra.architecture
uv run python -m tests.<affected_suite>

# Frontend (from frontend/)
bun run typecheck
bun run lint
bun test --parallel
bun run build

# Dev / Compose / Release scripts (from repository root)
uv run --project backend python -m unittest scripts.dev_test scripts.compose_test scripts.release_test
```

## Community

All participants are expected to follow our [Code of Conduct](CODE_OF_CONDUCT.md). To report a security issue, please follow [SECURITY.md](SECURITY.md) instead of opening a public issue.
