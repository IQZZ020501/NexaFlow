<div align="center">
  <img src="docs/assets/nexaflow-logo-animated.svg" width="96" height="96" alt="NexaFlow logo" />
  <h1>NexaFlow</h1>
  <p>Open-source, self-hosted AI Agent &amp; workflow platform</p>

  <p>
    <strong>English</strong> · <a href="README.zh-CN.md">简体中文</a>
  </p>

  <p>
    <a href="https://github.com/IQZZ020501/NexaFlow/actions/workflows/ci.yml"><img src="https://github.com/IQZZ020501/NexaFlow/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI" /></a>
    <img src="https://img.shields.io/badge/Python-3.11%2B-3776AB" alt="Python 3.11+" />
    <img src="https://img.shields.io/badge/Next.js-16-000000" alt="Next.js 16" />
    <a href="https://coderabbit.ai"><img src="https://img.shields.io/coderabbit/prs/github/IQZZ020501/NexaFlow?utm_source=oss&amp;utm_medium=github&amp;utm_campaign=IQZZ020501%2FNexaFlow&amp;labelColor=171717&amp;color=FF570A&amp;link=https%3A%2F%2Fcoderabbit.ai&amp;label=CodeRabbit+Reviews" alt="CodeRabbit Pull Request Reviews" /></a>
    <a href="LICENSE"><img src="https://img.shields.io/badge/License-GPLv3-blue" alt="GPLv3 license" /></a>
  </p>
</div>

<p align="center">
  <a href="#features">Features</a> ·
  <a href="#quick-start">Quick Start</a> ·
  <a href="#local-development">Local Development</a> ·
  <a href="#architecture">Architecture</a> ·
  <a href="#documentation">Docs</a> ·
  <a href="#screenshots">Screenshots</a>
</p>

NexaFlow brings AI Agents, visual workflows, knowledge bases, sandboxed file authoring, and automations into one multi-workspace platform.

## Features

- **Agent Chat & Subagents** — Streaming replies, voice input (STT), long-term memory, context compaction, interactive questions, tool approvals, read-only subagent delegation, and disconnect recovery.
- **Visual Workflows** — Drag-and-drop canvas with 5 templates, hover-to-insert wiring, visual variable pickers, and LLM, RAG, HTTP, condition, loop, form, tool, and Agent nodes.
- **Models & Image Generation** — Connect OpenAI, Anthropic, Gemini, DeepSeek, Bailian, Kimi, Ollama, vLLM, and compatible endpoints; supports personal vs. shared models and image generation across 18 providers with aspect ratio, resolution, and quality options.
- **Knowledge Bases (RAG)** — Import Office, PDF (with optional vision OCR for scans), Markdown, HTML, CSV, QA sheets, and ZIP archives; hybrid Qdrant vector + PostgreSQL BM25 search, optional reranking, source citations, and retrieval evaluation.
- **Sandboxed Files & Skills** — Upload files, folders, or ZIPs directly in chat; create and edit Word, Excel, PDF, and PowerPoint files in OpenSandbox with side-by-side live previews; import `SKILL.md` or ZIP skill bundles with version pinning.
- **MCP, Integrations & Chat Channels** — Streamable HTTP / SSE MCP servers with OAuth; personal email (IMAP/SMTP) and on-demand CLI integrations (GitHub, Notion, Feishu, Dida365, Tencent Meeting); connect published Agents directly to WeChat and Feishu chat.
- **Automations & Publishing** — One-time, scheduled, and webhook triggers with notifications; immutable versioned publishing, custom chat appearance, website embeds, `.nf` import/export, and OpenAI-compatible Responses & Chat Completions APIs.
- **Multi-Tenant & Enterprise** — Workspaces, teams, fine-grained permissions, audit logs, security center, enterprise SSO (Feishu, DingTalk, WeCom, generic OIDC), and trilingual UI (EN / 简体中文 / 繁體中文).

## Quick Start

Requires Docker Engine and Docker Compose v2.23.1+. OpenSandbox is bundled in [docker-compose.yml](docker-compose.yml).

1. **Copy and configure** — Copy [docker-compose.yml](docker-compose.yml) (or a versioned asset from [Releases](https://github.com/IQZZ020501/NexaFlow/releases)) into an empty directory and fill in `x-settings` at the top:

   | Setting | Description |
   | --- | --- |
   | `postgres-password` | Strong PostgreSQL password (`openssl rand -hex 32`) |
   | `admin-password` | Initial `admin` password (change on first login) |
   | `sandbox-api-key` | Random secret shared between backend services and OpenSandbox |
   | `public-app-url` | Public URL users open, e.g. `http://<server-ip>:8080` |
   | `web-port` | Host-to-container port mapping (default `8080:3000`) |
   | `environment` | `development` for HTTP; configure HTTPS before switching to `production` |

2. **Start services**:

   ```bash
   docker compose config --quiet
   docker compose pull
   docker compose up -d --wait
   ```

3. **Open NexaFlow** — Visit `http://<server-ip>:8080` and sign in as `admin`. Health check: `/health`, API docs: `/docs`.

For HTTPS, upgrades, scaling `agent-worker`, or dedicated Kata/VM sandbox hosts, see the [Deployment Guide](docs/DEPLOYMENT.md) and [OpenSandbox Deployment](deploy/opensandbox/README.md).

## Local Development

Requires Docker, Docker Compose v2.23.1+, Python 3.11+ (3.14 recommended), [uv](https://docs.astral.sh/uv/), Node.js, Bun, and Make.

```bash
make dev
```

This initializes `.env`, syncs dependencies, starts PostgreSQL / Redis / Qdrant / OpenSandbox, runs migrations, and launches API, Celery worker (with auto-reload), and Next.js together.

Run `make doctor` to check prerequisites before starting. The launcher also runs these checks on failure. For background development, use `make dev-daemon` and then `make stop` in the same checkout. This leaves Docker infrastructure and any reused OpenSandbox server running. See [local development](docs/DEPLOYMENT.md#本地开发与诊断) for logs and shutdown behavior.

- Web UI: <http://localhost:3000>
- API Docs: <http://localhost:8000/docs>
- Standalone instructions: [Backend](backend/README.md) · [Frontend](frontend/README.md) · [Testing & Conventions](AGENTS.md)

## Architecture

| Layer | Stack |
| --- | --- |
| Frontend | Next.js 16, React 19, TypeScript, Bun, shadcn/ui, Tailwind CSS, React Flow |
| Backend | Python 3.11+, FastAPI, SQLAlchemy Async, Alembic, PostgreSQL 17 |
| Async & Queue | Celery, Redis, durable checkpoints & run events |
| Retrieval | Qdrant, `pg_search` BM25 (Jieba), RRF, optional reranking |
| Execution | OpenSandbox isolated Python / Node.js containers (`dns+nft` default-deny) |

```text
NexaFlow/
├── docker-compose.yml  Single-host deployment template
├── backend/            FastAPI API, modular monolith services, Celery & Alembic
├── frontend/           Next.js App Router, UI components & trilingual i18n
├── sandbox/            OpenSandbox execution image & built-in office/skill guides
├── deploy/             Dockerfiles, execution host tooling & Nginx examples
└── docs/               Architecture, API & deployment documentation
```

## Documentation

Full index: [docs/INDEX.md](docs/INDEX.md) *(detailed engineering docs are primarily in Chinese)*

- [Architecture (Modular Monolith)](docs/MODULAR_MONOLITH.md)
- [Deployment & Operations](docs/DEPLOYMENT.md) · [OpenSandbox Hosts](deploy/opensandbox/README.md)
- [Agent Runtime](docs/AGENTS_RUNTIME.md) · [Run Reliability](docs/RUN_RELIABILITY.md)
- [Workflows](docs/WORKFLOWS.md) · [Automations](docs/AUTOMATIONS.md) · [Knowledge Base](docs/KNOWLEDGE.md)
- [Skills](docs/SKILLS.md) · [MCP](docs/MCP.md) · [Integrations & Chat Channels](docs/INTEGRATIONS.md)
- [Model Provider Matrix](docs/model-providers.md) · [Enterprise Identity](docs/ENTERPRISE_IDENTITY.md) · [HTTP & OpenAI API](docs/API.md)

## Contributing & License

Pull requests are welcome against `main` using Conventional Commits (`<type>(<scope>): <summary>`). See [AGENTS.md](AGENTS.md) for development rules and test commands.

Licensed under [GNU GPL v3.0](LICENSE). The bundled PostgreSQL image includes `pg_search` Community under AGPLv3; see [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) for third-party license notes.

## Screenshots

### Agent Builder & Live Preview

Configure models, prompts, knowledge bases, tools, and appearance with live side-by-side testing.

![Agent Builder](docs/assets/agent-builder.png)

### Side-by-Side File Preview

Preview generated HTML, Markdown, images, Mermaid, PDF, and Office files on the right without interrupting chat.

![File Preview](docs/assets/agent-file-preview.png)

### Visual Workflows

Build branching, multi-step flows with hover-to-insert nodes, visual variable references, and versioned releases.

![Visual Workflows](docs/assets/workflow-canvas.png)

### Knowledge Base Management

Manage documents, chunking, vectorization progress, background jobs, and retrieval evaluations.

![Knowledge Base](docs/assets/knowledge-base-documents.png)

### Tools, Skills & Integrations

Manage office Skills, MCP servers, official CLI integrations, and chat channels in one place.

![Tools and Integrations](docs/assets/tools-skills.png)

### Model Providers

Select a provider protocol and configure chat, vision, embedding, rerank, speech, or image models.

![Model Providers](docs/assets/model-provider-selection.png)

### Publishing, Embeds & API

Publish shareable chat pages, embed widgets on external sites, and manage per-app OpenAI-compatible API keys.

![Application Publishing](docs/assets/application-publishing.png)

### Workspaces & System Administration

Manage workspaces, teams, permissions, audit logs, security policies, and enterprise login.

![Workspace Management](docs/assets/workspace-management.png)
