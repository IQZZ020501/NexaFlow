<div align="center">
  <img src="frontend/public/NexaFlow-logo.png" width="96" alt="NexaFlow logo" />
  <h1>NexaFlow</h1>
  <p>开源、可自托管的 AI Agent 与工作流平台</p>
  <p>连接模型、知识与工具，在对话中处理文件，把任务发布为应用或自动化。</p>

  <p>
    <a href="https://github.com/IQZZ020501/NexaFlow/actions/workflows/ci.yml"><img src="https://github.com/IQZZ020501/NexaFlow/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI" /></a>
    <img src="https://img.shields.io/badge/Python-3.11%2B-3776AB" alt="Python 3.11+" />
    <img src="https://img.shields.io/badge/Next.js-16-000000" alt="Next.js 16" />
    <a href="https://coderabbit.ai"><img src="https://img.shields.io/coderabbit/prs/github/IQZZ020501/NexaFlow?utm_source=oss&amp;utm_medium=github&amp;utm_campaign=IQZZ020501%2FNexaFlow&amp;labelColor=171717&amp;color=FF570A&amp;link=https%3A%2F%2Fcoderabbit.ai&amp;label=CodeRabbit+Reviews" alt="CodeRabbit Pull Request Reviews" /></a>
    <a href="LICENSE"><img src="https://img.shields.io/badge/License-GPLv3-blue" alt="GPLv3 license" /></a>
  </p>
</div>

[核心能力](#核心能力) · [界面截图](#界面截图) · [快速开始](#快速开始) · [创建第一个应用](#创建第一个应用) · [本地开发](#本地开发) · [文档导航](#文档导航)

## 项目简介

NexaFlow 将 Agent 对话、可视化工作流、知识库和自动化放在同一个工作空间，适合知识问答、资料分析、办公文件处理和业务任务执行。个人可以接入自己的模型与工具，团队可以共享模型、知识库和已发布应用。

Agent 根据任务按需调用知识检索、MCP 和技能（Skills），支持长期记忆、上下文压缩、人工审批和执行恢复；工作流通过画布明确节点和分支。调试完成后，可以发布为访问页面或 API，也可以通过定时任务和 Webhook 自动触发。

本 README 描述当前源码能力。安装时请使用对应发行版的镜像与配置，版本差异见[快速开始](#快速开始)。

## 核心能力

| 能力 | 说明 |
| --- | --- |
| Agent 对话 | 流式回答、长期记忆、上下文压缩、运行中追加任务、交互式追问与看图、工具审批、有界并发排队与断线后恢复。 |
| 可视化工作流 | 提供 5 种开箱模板、悬停引导插入与自动连线、可视化变量选择和修订号校验；在画布中组合模型、知识检索、HTTP 请求、条件、循环、表单、变量、工具和 Agent 节点，支持节点重试、错误分支与版本发布。 |
| 知识库与 RAG | 文档和 QA 表导入、Markdown 预览、层级分段、向量与 BM25 混合检索、可选重排、来源引用和检索评测。 |
| 模型接入 | 对接 OpenAI、Anthropic、Gemini、DeepSeek、百炼、Kimi、Ollama、vLLM 等供应商或兼容服务；个人模型与工作空间共享模型分别管理。 |
| MCP 与应用集成 | 接入 Streamable HTTP / SSE MCP 服务，支持 OAuth、持久远端任务与按服务整组授权。个人邮箱使用 IMAP/SMTP，滴答清单、飞书、腾讯会议、GitHub 和 Notion CLI 在 OpenSandbox 中按需安装。共享 Agent 可限定操作范围，每位成员使用自己的账号。 |
| 技能 | 导入 `SKILL.md` 或 ZIP 技能包，按需加载指令、参考资料及 Python / JavaScript 脚本，固定版本绑定，依赖安装逐次审批。 |
| 对话文件 | 直接上传文件、文件夹或 ZIP，跨消息继续处理；通过文档、PDF、表格和演示文稿指南生成或修改文件，右侧预览与聊天并行。 |
| 自动化与通知 | 已发布 Agent / 工作流支持单次、每日、每周和 Webhook 触发，也可在 Agent 对话中直接创建与管理；支持查看执行结果、接收通知并处理审批或表单。 |
| 应用发布 | 草稿调试与不可变发布版本分离，支持一键复制和跨部署 `.nf` 文件导入导出，提供访问页面、应用专属 API Key 和 [OpenAI 兼容接口](docs/API.md#openai-兼容对话)。Responses 和 Chat Completions 均支持后台任务、审批、表单续跑和内联附件，Agent 可按外部用户启用长期记忆。 |
| 团队协作 | 多工作空间、团队与资源授权，个人对话项目、审计、用户名/邮箱与企业登录、安全中心和消息中心；支持简体中文、繁体中文、英文与外观设置。 |

## 快速开始

使用 Docker Compose 单机部署，服务器需要 Docker Engine 和 Docker Compose v2.23.1+，无需安装 Python 或 Node.js。需要修改源码时使用[本地开发](#本地开发)。

> **安装最新版可直接使用仓库根目录的 [docker-compose.yml](docker-compose.yml)。** 文件首行标明发行版本。需要指定版本或校验文件时，请从 [Releases](https://github.com/IQZZ020501/NexaFlow/releases) 下载对应的 `docker-compose.yml` 和 `SHA256SUMS`。

### 1. 修改配置

首次安装请把 `docker-compose.yml` 复制到独立的空目录，避免将私有配置提交到仓库。使用发行附件时，请在编辑前用同次下载的文件运行 `sha256sum --check SHA256SUMS`。升级时保留原目录和数据，按[升级说明](docs/DEPLOYMENT.md#4-日志升级与数据保留)操作。部署不依赖源码或 `.env`，OpenSandbox 配置已内置。

先编辑文件顶部 `x-settings`：

| 配置 | 部署前填写 |
| --- | --- |
| `postgres-password` | 数据库强密码 |
| `admin-password` | 初始管理员密码，首次登录后修改 |
| `sandbox-api-key` | 必填。自行生成独立随机密钥，用于业务服务访问 OpenSandbox，无需申请 |
| `public-app-url` | 用户实际访问的网站地址，如 `http://你的服务器IP:8080`，不带 `/api` 等路径 |
| `web-port` | `宿主端口:容器端口`，默认 `8080:3000`；按需修改左侧端口，并同步网站地址 |
| `environment` | HTTP 使用 `development`。切换到 `production` 前先[配置 HTTPS 和执行镜像](docs/DEPLOYMENT.md#3-https网络与执行隔离) |

每项凭据分别运行 `openssl rand -hex 32` 生成，不要共用。保留 `&postgres-password` 等 YAML anchor，仅替换配置值；密码中的字面 `$` 必须写成 `$$`。完整示例、HTTPS、账号恢复与反向代理配置见[单机安装](docs/DEPLOYMENT.md#单机安装)。

### 2. 拉取并启动

OpenSandbox 是必选组件。Linux 主机首次安装时请先按[部署说明](docs/DEPLOYMENT.md#4-日志升级与数据保留)预建上传目录，确保应用能写入文件。填写凭据后在配置所在目录运行以下命令。

```bash
docker compose config --quiet
docker compose pull
docker compose up -d --wait
```

启动完成后访问 `http://你的服务器IP:8080`，默认管理员为 `admin`，密码使用配置中的 `admin-password`。模型、SMTP 与企业登录在系统内配置。健康检查为 `/health`，API 文档为 `/docs`。

### 3. 查看状态与升级

```bash
docker compose ps -a
docker compose logs -f opensandbox api frontend worker agent-worker
```

单机部署有 8 个常驻服务，包括 OpenSandbox 控制面。一次性 `migrate` 和 3 个镜像预拉取服务以 `Exited (0)` 结束是正常状态。后台 `worker` 内含唯一的 Beat，保持单实例。增加对话并发时扩容 `agent-worker`，见[部署说明](docs/DEPLOYMENT.md)。

Compose 只写版本标签。发行镜像 `nexaflow-app`、`nexaflow-postgres` 和 `nexaflow-sandbox` 使用同一版本号，支持 AMD64 / ARM64。详见[镜像命名与发布](docs/DEPLOYMENT.md#镜像命名与发布)。

升级前暂停新任务，等待在途任务结束，备份原配置和数据。将原密码、站点及网络设置迁入新版发行附件，保留 `deploy/data` 的挂载路径，再执行 `pull` 和 `up -d --wait`。从旧合并 `app` 拓扑升级时，先按[迁移说明](docs/DEPLOYMENT.md#单机安装)移除旧容器，避免两套 Worker 同时运行。

按外部模型 API、少量知识数据估算，小规模完整使用可从 4 vCPU / 8 GB、最多 2 台沙箱起步；这是未经过满载验收的容量建议，更多档位见[资源容量](docs/DEPLOYMENT.md#资源容量)。

## 创建第一个应用

1. **接入模型**　登录并进入工作空间，在「模型」页添加模型、检查连接。成员可使用个人主模型私有发布 Agent。发布到工作空间需要管理员配置的共享模型。
2. **按需准备知识与工具**　上传知识文档，等待索引完成。按需接入 MCP 或导入技能。在 Agent 的「设置 → 工具 → ＋ → 集成」中选择允许的操作，无需提前连接个人账号。普通对话无需预先配置知识库或工具。
3. **创建并调试**：创建 Agent，选择模型、填写提示词并关联所需能力；需要固定步骤时创建工作流，在画布中连接节点。
4. **处理与交付文件**：在对话中上传文件、文件夹或 ZIP，连续处理和修改。生成文件可直接下载，支持的格式可在右侧预览。
5. **发布与自动运行**　首次发布 Agent 默认选择「私有」，仅本人登录后可使用。打开应用概览进入聊天，或在「自动化」页设置定时任务。具有管理员权限的创建者还可发布到工作空间，供其他成员使用，并按需配置 API 和 Webhook。

## 使用边界

- **知识库格式**：DOCX、MD、MARKDOWN、PDF、TXT、PPTX、XLSX、XLS、HTML、CSV、JSON、XML、ZIP。PDF 默认提取文本层。扫描件可在自定义导入或重新分段时开启「识别 PDF 扫描页」，由已配置的视觉模型识别无文本的非空白页，可能产生模型费用。QA 导入需主动选择，支持带问题 / 答案表头的 XLSX 与 UTF-8、UTF-16、GB18030 CSV。
- **文件保存与预览**：单个生成文件最多 5 MiB，关联持久对话的文件随对话保留，独立工具测试生成的文件保留 24 小时；下载链接有效期为 24 小时。支持 HTML、Markdown、文本和源代码、JSON、CSV/TSV、图片、Mermaid、ZIP 目录、PDF、DOCX、XLSX、PPTX 预览，旧版 DOC / XLS / PPT 仅下载，复杂排版以原生应用打开的效果为准。
- **应用访问**　私有版本不支持 API Key、网站嵌入、Webhook 或工作流调用。启用个人邮箱等[个人集成](docs/INTEGRATIONS.md)的 Agent 可以发布到工作空间。登录成员在聊天中按需授权自己的账号，[个人定时任务](docs/AUTOMATIONS.md#权限与通知)只使用创建任务或切换版本时已确认的授权。个人集成不向 API Key、网站嵌入、Webhook、工作流或子任务开放。
- **执行隔离**：bash、技能脚本、办公文件处理和集成 CLI 通过 OpenSandbox 运行。执行容器按需创建，沙箱不可用时不会回退到业务宿主机。
- **系统时间**：界面、通知和定时任务使用中国标准时间（`Asia/Shanghai`），内部时间戳及截止时间使用 UTC。

## 本地开发

本地开发需要 Docker、Docker Compose v2.23.1+、Python 3.11+、[uv](https://docs.astral.sh/uv/)、Node.js、Bun 和 GNU Make。建议与 CI 和应用镜像保持一致，使用 Python 3.14、uv 0.14.0、Node.js 26.15.1 和 Bun 1.5.0。macOS 与 Linux 直接在仓库根目录运行：

```bash
make dev
```

首次运行会创建私有根 `.env`、同步依赖、启动 PostgreSQL / Redis / Qdrant、应用迁移，并统一托管 OpenSandbox、API、Worker 与前端。使用本地 OpenSandbox 时，启动脚本按需构建执行镜像，生成或复用控制面密钥，并在启动前拉取本机缺少的默认 `execd` 和 `egress` 镜像。旧版 `.env` 的空沙箱地址会自动切换到本地地址，已配置的外部执行主机继续生效。初始管理员密码在 `.env` 的 `BOOTSTRAP_ADMIN_PASSWORD` 中，修改该值不会重置已有账号。

访问 <http://localhost:3000>，API 文档为 <http://localhost:8000/docs>。按 `Ctrl+C`、关闭终端或开发启动脚本异常退出时，会清理本次启动的服务进程组，保留基础容器、数据和复用的 OpenSandbox。`make dev-sandbox` 是 `make dev` 的兼容别名。仅做隔离测试时可运行 `uv run --project backend python scripts/dev.py --no-sandbox`，本次跳过沙箱。

保存 `backend/app/` 下的 Python 文件会自动重载 API 和 Celery Worker。Worker 会等正在执行的任务结束，再加载最新代码。长任务会延后重载，期间新任务在队列中等待。

端口冲突时可用 `NEXAFLOW_DEV_API_PORT=8001 NEXAFLOW_DEV_FRONTEND_PORT=3001 make dev`。强制重建镜像使用 `make dev-rebuild`；仅刷新文件预览资源时，在 `frontend/` 运行 `bun run build:file-preview`。原生 Windows 请使用 WSL2，其他开发入口见[后端](backend/README.md)与[前端](frontend/README.md)说明。

## 技术与仓库结构

后端采用[分层模块化单体](docs/MODULAR_MONOLITH.md)，API 与 Worker 共享业务代码、数据库和版本，通过明确的模块接口协作。

| 层级 | 技术 |
| --- | --- |
| 前端 | Next.js 16、React 19、TypeScript、Bun、shadcn/ui、Tailwind CSS、React Flow |
| API 与持久化 | Python 3.11+、FastAPI、SQLAlchemy Async、Alembic、PostgreSQL 17 |
| 任务执行 | Celery、Redis、持久检查点与运行事件 |
| 知识检索 | Qdrant 向量检索、`pg_search` 0.28.3 BM25 / Jieba、RRF、可选重排 |
| 执行环境 | OpenSandbox、独立 Python / Node.js 镜像、按需创建与回收 |
| 部署 | 单文件 Docker Compose、AMD64 / ARM64 镜像、可选反向代理与独立执行主机 |

```text
NexaFlow/
├── docker-compose.yml  唯一的单机部署配置
├── backend/    FastAPI API、服务、能力适配器、Celery 与 Alembic
├── frontend/   Next.js App Router、页面组件、API 客户端与三语词典
├── sandbox/    OpenSandbox 独立执行镜像、任务协议与文件处理指南
├── deploy/     Dockerfile、独立执行主机配置与 Nginx 示例
├── docs/       模块、产品与工程文档
├── scripts/    仓库辅助脚本
└── .github/    CI 校验与手动镜像发布工作流
```

## 文档导航

| 需要了解 | 文档 |
| --- | --- |
| 模块职责与代码入口 | [文档索引](docs/INDEX.md) |
| 整个项目的架构与模块边界 | [模块化单体](docs/MODULAR_MONOLITH.md) |
| 业务服务部署、配置与数据存储 | [部署说明](docs/DEPLOYMENT.md) |
| 独立执行主机、镜像与网络策略 | [OpenSandbox 部署](deploy/opensandbox/README.md) |
| Agent 运行、持久化与恢复 | [Agent 运行时](docs/AGENTS_RUNTIME.md) |
| 并发准入、排队、幂等与重试 | [运行可靠性](docs/RUN_RELIABILITY.md) |
| 定时任务、Webhook 与个人通知 | [自动化](docs/AUTOMATIONS.md) |
| 文件上传、连续修改与个人项目 | [对话文件](docs/PROJECT_FILES.md) |
| 知识导入、检索与评测 | [知识库](docs/KNOWLEDGE.md) |
| 跨环境迁移和模板分享 | [导入、导出与复制应用](docs/APPLICATION_TRANSFER.md) |
| 搜索服务配置与授权 | [内置联网搜索](docs/WEB_SEARCH.md) |
| 工作流节点与执行语义 | [工作流说明](docs/WORKFLOWS.md) |
| 技能包格式、授权与脚本执行 | [技能](docs/SKILLS.md) |
| MCP 接入、OAuth 与服务授权 | [MCP 接入](docs/MCP.md) |
| 第三方应用账号与工具 | [集成配置](docs/INTEGRATIONS.md) |
| 模型供应商与适配方式 | [模型接入矩阵](docs/model-providers.md) |
| 飞书、钉钉、企业微信与通用 OIDC 登录 | [企业身份接入](docs/ENTERPRISE_IDENTITY.md) |
| 认证、工作空间与接口约定 | [HTTP API 与契约](docs/API.md) |
| 前端路由、交互与文件预览 | [前端模块](docs/FRONTEND.md) |

## 测试

从仓库根目录校验开发、部署和发行打包入口：

```bash
uv run --project backend python -m unittest scripts.dev_test scripts.compose_test scripts.release_test
```

后端按受影响模块运行套件，例如：

```bash
cd backend
uv run python -m tests.agents.unit
uv run python -m tests.knowledge.unit
uv run python -m tests.workflows.unit
uv run python -m tests.infra.architecture
```

前端：

```bash
cd frontend
bun run typecheck
bun run lint
bun test --parallel
bun run build
```

完整检查清单与覆盖率命令见 [AGENTS.md](AGENTS.md)，CI 以[工作流配置](.github/workflows/ci.yml)为准。执行镜像和真实 OpenSandbox 检查见[执行主机部署说明](deploy/opensandbox/README.md)。

## 安全说明

- 真实凭据只保存在私有配置中；部署前替换占位密码，不提交 `.env` 或含真实密码的 Compose。
- 数据库、Redis 和 Qdrant 不对外发布；配置 HTTPS 和反向代理时精确限定可信来源，见[部署说明](docs/DEPLOYMENT.md)。
- 只有 OpenSandbox 控制面持有 Docker socket，业务容器不执行用户代码；默认沙箱使用普通 Docker 与 `dns+nft`，共享宿主内核。需要虚拟机隔离时使用[独立 Linux/Kata 主机](deploy/opensandbox/README.md)，当前本地检查不能代替生产 Kata 验收。
- HTML、Markdown、文本、图片、Mermaid、PDF 和 Office 预览在隔离 iframe 中使用本地资源解析，不向第三方预览服务发送文件或下载凭据。

## 贡献

`main` 分支受保护，变更通过 Pull Request 合入。提交信息和 PR 标题使用 Conventional Commits：

```text
<type>(<scope>): <summary>
```

开始贡献前请阅读 [AGENTS.md](AGENTS.md)，并确保受影响模块的最小测试、静态检查和构建检查通过。

## 许可证

本项目基于 [GNU General Public License v3.0](LICENSE) 发布。内置数据库镜像使用的 `pg_search` Community 扩展采用 AGPLv3，第三方组件仍保留各自许可条款；部署前请查阅 [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)。

## 界面截图

### Agent 构建与调试

配置对话模型、生图模型、系统提示词、知识库和工具，并在右侧实时预览调试。

![Agent 构建与调试：左侧模型与提示词配置，右侧实时调试预览](docs/assets/agent-builder.png)

### 对话中的文件预览

点击对话生成的文件卡片后，右侧无遮挡显示预览，左侧仍可继续提问。下图展示 HTML 产品简报；Markdown、文本、图片、Mermaid、PDF、Word、Excel 和 PPTX 共用文件预览面板。

![文件侧栏预览：左侧继续聊天，右侧查看 NexaFlow 产品简报](docs/assets/agent-file-preview.png)

### 可视化工作流

在画布上编排开始节点、条件分支、变量赋值、模型调用、多路召回与回复节点，支持悬停插节点、可视化变量引用、试运行与发布版本。

![可视化工作流：多分支条件分流、多路召回与模型节点编排](docs/assets/workflow-canvas.png)

### 知识库文档管理

集中查看文档列表、分段数量与向量化进度，并进入后台任务、检索评测与设置。

![知识库文档管理：文档列表、向量化进度和文档操作](docs/assets/knowledge-base-documents.png)

### 工具、技能与集成

工具页统一管理办公文件技能、Streamable HTTP / SSE MCP 服务以及第三方集成。下图展示滴答清单、飞书、腾讯会议、GitHub 和 Notion 官方 CLI 集成入口。

![工具集成目录：滴答清单、飞书、腾讯会议、GitHub 与 Notion 集成](docs/assets/tools-skills.png)

### 模型供应商

按供应商选择模型接入方式，再填写模型标识、连接地址与凭据；完整支持范围见[模型接入矩阵](docs/model-providers.md)。

![模型接入：供应商选择窗口](docs/assets/model-provider-selection.png)

### 应用发布与 API

在应用概览中获取公开访问链接、打开接口文档并管理应用专属 API Key。截图中的地址仅为本地演示地址。

要把 Agent 或工作流加入现有网站，打开「嵌入网站 → 获取嵌入代码」，启用嵌入并保存允许的网站来源。应用发布后即可复制页面内嵌或悬浮窗口代码。默认需要工作空间成员登录，开放匿名访问前请阅读[权限与接入说明](docs/API.md#网站嵌入)。

![应用发布：公开访问链接、API 地址和密钥管理入口](docs/assets/application-publishing.png)

### 工作空间与系统管理

按团队或业务场景划分工作空间，管理成员、资源授权、审计日志、安全中心、企业登录与工作空间治理。

![系统管理：工作空间列表及系统管理侧栏导航](docs/assets/workspace-management.png)
