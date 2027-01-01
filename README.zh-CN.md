<div align="center">
  <img src="docs/assets/nexaflow-logo-animated.svg" width="96" height="96" alt="NexaFlow logo" />
  <h1>NexaFlow</h1>
  <p>开源、可自托管的 AI Agent 与工作流平台</p>

  <p>
    <a href="README.md">English</a> · <strong>简体中文</strong>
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
  <a href="#核心能力">核心能力</a> ·
  <a href="#快速开始">快速开始</a> ·
  <a href="#本地开发">本地开发</a> ·
  <a href="#架构与目录">架构与目录</a> ·
  <a href="#文档导航">文档导航</a> ·
  <a href="#界面截图">界面截图</a>
</p>

NexaFlow 将 AI Agent、可视化工作流、知识库、沙箱文件处理与自动化整合在同一多工作空间平台中。

## 核心能力

- **Agent 对话与子代理**：流式回答、语音转文字输入、长期记忆、上下文压缩、交互式追问、工具审批、只读子代理并行分工与断线恢复。
- **可视化工作流**：内置 5 套模板、悬停插入与自动连线、可视化变量选择，支持模型、知识检索、HTTP、条件、循环、表单、工具与 Agent 节点。
- **模型与生图接入**：支持 OpenAI、Anthropic、Gemini、DeepSeek、百炼、Kimi、Ollama、vLLM 等兼容服务；区分个人与共享模型，开放 18 家供应商文生图及画幅、分辨率、画质控制。
- **知识库与 RAG**：支持 Office、PDF（可选视觉模型识别扫描件）、Markdown、HTML、CSV、QA 表与 ZIP 导入；Qdrant 向量 + PostgreSQL BM25 混合检索、可选重排、来源引用与检索评测。
- **沙箱文件与技能**：对话中直接上传文件、文件夹或 ZIP；在 OpenSandbox 内生成和修改 Word、Excel、PDF、PPT 并支持右侧实时预览；支持导入固定版本的 `SKILL.md` / ZIP 技能包。
- **MCP、集成与对话渠道**：支持 Streamable HTTP / SSE MCP 与 OAuth；个人邮箱（IMAP/SMTP）与按需安装的官方 CLI 集成（GitHub、Notion、飞书、滴答清单、腾讯会议）；已发布 Agent 支持直接接入微信与飞书对话。
- **自动化与发布**：支持单次、定时、Webhook 触发及消息通知；草稿与发布版本分离，支持自定义外观、网站嵌入、`.nf` 导入导出及 OpenAI 兼容 Responses / Chat Completions 接口。
- **多租户与企业治理**：多工作空间、团队与细粒度授权、审计日志、安全中心、企业登录（飞书、钉钉、企业微信、通用 OIDC），支持简中、繁中、英文与主题外观。

## 快速开始

需要 Docker Engine 与 Docker Compose v2.23.1+，[docker-compose.yml](docker-compose.yml) 已内置 OpenSandbox。

1. **准备配置**：复制根目录 [docker-compose.yml](docker-compose.yml)（或从 [Releases](https://github.com/IQZZ020501/NexaFlow/releases) 下载对应发行版）到独立空目录，编辑顶部 `x-settings`：

   | 配置项 | 说明 |
   | --- | --- |
   | `postgres-password` | 数据库强密码（可用 `openssl rand -hex 32` 生成） |
   | `admin-password` | 初始 `admin` 密码，首次登录后修改 |
   | `sandbox-api-key` | 业务服务访问 OpenSandbox 的随机密钥 |
   | `public-app-url` | 实际访问地址，如 `http://你的服务器IP:8080` |
   | `web-port` | 端口映射，默认 `8080:3000` |
   | `environment` | HTTP 用 `development`，配置好 HTTPS 后再切 `production` |

2. **拉取并启动**：

   ```bash
   docker compose config --quiet
   docker compose pull
   docker compose up -d --wait
   ```

3. **开始使用**：访问 `http://你的服务器IP:8080`，使用 `admin` 登录。健康检查为 `/health`，API 文档为 `/docs`。

HTTPS、升级迁移、`agent-worker` 扩容及独立 Kata/VM 执行主机配置见[部署说明](docs/DEPLOYMENT.md)与 [OpenSandbox 部署](deploy/opensandbox/README.md)。

## 本地开发

需要 Docker、Docker Compose v2.23.1+、Python 3.11+（推荐 3.14）、[uv](https://docs.astral.sh/uv/)、Node.js、Bun 和 Make。

```bash
make dev
```

自动初始化 `.env`、同步依赖、启动 PostgreSQL / Redis / Qdrant / OpenSandbox、执行迁移，并统一托管 API、支持热重载的 Celery Worker 和前端。

启动前可用 `make doctor` 检查环境，启动失败时也会自动诊断。需要后台运行时用 `make dev-daemon`，在同一工作树执行 `make stop` 停止。Docker 基础设施和复用的 OpenSandbox 会继续运行。日志与停止范围见[本地开发与诊断](docs/DEPLOYMENT.md#本地开发与诊断)。

- 前端界面：<http://localhost:3000>
- API 文档：<http://localhost:8000/docs>
- 独立启动与规范：[后端说明](backend/README.md) · [前端说明](frontend/README.md) · [测试与开发规范](AGENTS.md)

## 架构与目录

| 层级 | 技术栈 |
| --- | --- |
| 前端 | Next.js 16、React 19、TypeScript、Bun、shadcn/ui、Tailwind CSS、React Flow |
| 后端 | Python 3.11+、FastAPI、SQLAlchemy Async、Alembic、PostgreSQL 17 |
| 异步任务 | Celery、Redis、持久检查点与运行事件 |
| 知识检索 | Qdrant、`pg_search` BM25（Jieba）、RRF、可选重排 |
| 沙箱执行 | OpenSandbox 隔离 Python / Node.js 容器（默认拒绝出网） |

```text
NexaFlow/
├── docker-compose.yml  单机部署配置
├── backend/            FastAPI API、分层模块化服务、Celery 与 Alembic
├── frontend/           Next.js App Router、页面组件与三语词典
├── sandbox/            OpenSandbox 执行镜像与内置办公/技能指南
├── deploy/             Dockerfile、独立执行主机工具与 Nginx 示例
└── docs/               架构、接口与部署文档
```

## 文档导航

完整索引见 [docs/INDEX.md](docs/INDEX.md)：

- [系统架构（模块化单体）](docs/MODULAR_MONOLITH.md)
- [部署与运维](docs/DEPLOYMENT.md) · [OpenSandbox 执行主机](deploy/opensandbox/README.md)
- [Agent 运行时](docs/AGENTS_RUNTIME.md) · [运行可靠性](docs/RUN_RELIABILITY.md)
- [工作流](docs/WORKFLOWS.md) · [自动化](docs/AUTOMATIONS.md) · [知识库](docs/KNOWLEDGE.md)
- [技能](docs/SKILLS.md) · [MCP 接入](docs/MCP.md) · [集成与对话渠道](docs/INTEGRATIONS.md)
- [模型接入矩阵](docs/model-providers.md) · [企业身份接入](docs/ENTERPRISE_IDENTITY.md) · [HTTP 与 OpenAI 接口](docs/API.md)

## 贡献与许可证

`main` 分支受保护，变更请通过 Pull Request 提交，标题与提交信息遵循 Conventional Commits（`<type>(<scope>): <summary>`）。开发与验证命令见 [AGENTS.md](AGENTS.md)。

本项目基于 [GNU GPL v3.0](LICENSE) 开源。内置 PostgreSQL 镜像包含采用 AGPLv3 的 `pg_search` Community 扩展，第三方组件许可说明见 [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)。

## 界面截图

### Agent 构建与调试

配置模型、提示词、知识库、工具与外观，右侧实时预览调试。

![Agent 构建与调试](docs/assets/agent-builder.png)

### 对话文件侧栏预览

右侧直接预览生成的 HTML、Markdown、图片、Mermaid、PDF 与 Office 文件，不影响左侧继续对话。

![对话文件侧栏预览](docs/assets/agent-file-preview.png)

### 可视化工作流

在画布上编排分支、变量、模型与多路召回节点，支持悬停插节点与版本发布。

![可视化工作流](docs/assets/workflow-canvas.png)

### 知识库文档管理

管理文档列表、分段、向量化进度、后台任务与检索评测。

![知识库文档管理](docs/assets/knowledge-base-documents.png)

### 工具、技能与集成

统一管理办公技能、MCP 服务、官方 CLI 集成与对话渠道。

![工具集成目录](docs/assets/tools-skills.png)

### 模型供应商

按供应商协议接入对话、视觉、向量、重排、语音及生图模型。

![模型供应商选择](docs/assets/model-provider-selection.png)

### 应用发布与 API

管理公开访问链接、网站嵌入代码与应用专属 OpenAI 兼容 API Key。

![应用发布与 API](docs/assets/application-publishing.png)

### 工作空间与系统管理

管理多工作空间、团队、权限、审计日志、安全中心与企业登录。

![工作空间与系统管理](docs/assets/workspace-management.png)
