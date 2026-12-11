<div align="center">
  <img src="frontend/public/NexaFlow-logo.png" width="96" alt="NexaFlow logo" />
  <h1>NexaFlow</h1>
  <p>面向团队的 AI 应用编排平台，将知识库、模型、Agent、工作流与统一工具能力组织在同一工作空间中。</p>

  <p>
    <a href="https://github.com/IQZZ020501/NexaFlow/actions/workflows/ci.yml"><img src="https://github.com/IQZZ020501/NexaFlow/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI" /></a>
    <img src="https://img.shields.io/badge/Python-3.11%2B-3776AB" alt="Python 3.11+" />
    <img src="https://img.shields.io/badge/Next.js-16-000000" alt="Next.js 16" />
    <a href="https://coderabbit.ai"><img src="https://img.shields.io/coderabbit/prs/github/IQZZ020501/NexaFlow?utm_source=oss&amp;utm_medium=github&amp;utm_campaign=IQZZ020501%2FNexaFlow&amp;labelColor=171717&amp;color=FF570A&amp;link=https%3A%2F%2Fcoderabbit.ai&amp;label=CodeRabbit+Reviews" alt="CodeRabbit Pull Request Reviews" /></a>
    <a href="LICENSE"><img src="https://img.shields.io/badge/License-GPLv3-blue" alt="GPLv3 license" /></a>
  </p>
</div>

[核心能力](#核心能力) · [快速开始](#快速开始) · [创建第一个应用](#创建第一个应用) · [本地开发](#本地开发) · [文档导航](#文档导航) · [界面截图](#界面截图)

## 项目简介

NexaFlow 是面向团队的 AI 应用构建与运行平台，适合知识问答、资料整理、文档生成和业务流程编排。模型、知识库、Agent、工作流、MCP 与 Skills 在同一工作空间中管理，资源访问受工作空间和团队权限约束。

Agent 通过通用模型与工具循环完成任务，按需使用知识检索、MCP 和 Skills；工作流通过可视化画布定义执行顺序。两者共用持久运行、权限审批、工具调用记录与隔离执行能力，支持从控制台调试到发布访问页面和 API 接入。

## 核心能力

| 能力 | 说明 |
| --- | --- |
| 自动化与通知 | 已发布 Agent／Workflow 的单次、每日、每周及 Webhook 触发，串行运行、持久恢复、个人任务通知与审批／表单续跑；见[自动化说明](docs/AUTOMATIONS.md)。 |
| 应用构建与发布 | 统一管理 Agent 和工作流，保留草稿与不可变发布版本，提供访问页面、独立 API Key 和接口文档。 |
| Agent 运行时 | 支持流式回答、结合个人记忆画像的相关问题推荐、可管理的长期记忆、对话记忆、上下文压缩、运行中追加输入、工具审批和模型用量记录；通过 Celery、租约、checkpoint 与事件恢复执行。配置 OpenSandbox 时，新建 Run 默认具备在隔离环境中执行 bash 的能力。 |
| 知识库与 RAG | 支持文档与 QA 导入、智能层级分段、规范化 Markdown 预览、Qdrant 向量与 `pg_search` BM25 混合检索、RRF/可选重排、引用和检索评测。 |
| 可视化工作流 | React Flow 画布支持模型、知识检索、分类、条件、表单、变量、工具与已发布 Agent 等节点，提供草稿调试、版本管理和节点执行记录。 |
| MCP 与统一工具 | 内置与 MCP 工具共享版本、授权和调用账本。MCP 支持 Streamable HTTP 和 SSE；远程凭据加密保存（本地 stdio MCP 已退役）。 |
| 第三方应用集成 | 滴答清单、飞书和腾讯会议默认未安装，用户通过平台登录授权安装并可卸载；滴答对齐官方 DIDA CLI 的 50 项业务工具，飞书采用官方 CLI 的个人应用与账号授权流程，按需发现 289 项业务接口，腾讯会议提供会议管理、录制、纪要与转写等 35 项工具，已安装账号可更新工具目录；账号连接按用户与工作空间隔离，详见[集成配置](docs/INTEGRATIONS.md)。 |
| Skills | 导入 `SKILL.md` 或 ZIP 技能包，按需加载指令、参考文件和 Python/JavaScript 脚本；固定版本绑定到 Agent，脚本依赖安装需逐次审批。 |
| 文件与图片生成 | 内置 Word、PDF、Excel、PPTX 文件渲染工具，可按需接入生图模型；HTML、PDF、DOCX、XLSX、PPTX 在聊天右侧预览，查看文件时可以继续对话。 |
| 公开对话项目 | 在已发布 Agent 的聊天中创建个人项目，组织多段对话、共用项目说明和只读资料；支持移动对话、保存生成文件、归档与恢复。 |
| 模型接入 | 当前提供 22 个供应商目录项，包括 OpenAI、Anthropic、Bedrock、Azure OpenAI、Gemini、DeepSeek、阿里云百炼、Kimi、Ollama、vLLM 和自定义 OpenAI 兼容服务；支持对话、视觉、向量、重排和生图模型，具体类型取决于供应商。 |
| 团队与管理 | 多工作空间、团队和资源级授权，审计日志、公告与消息中心、SMTP 邮件、企业登录及会话管理；界面支持简体中文、繁体中文、英文和多种外观设置。 |

### 使用边界

- **知识库上传**：接受 DOCX、MD、MARKDOWN、PDF、TXT、PPTX、XLSX、XLS、HTML、CSV、JSON、XML、ZIP。PDF 提取已有文本层，不做 OCR；扫描件需要先转成可提取文本的文档。QA 模式需主动选择，支持带问题/答案表头的 XLSX 和 UTF-8 CSV。
- **文件预览**：支持 HTML/HTM、PDF、DOCX、XLSX、PPTX；旧版 DOC、XLS、PPT 仅提供下载。生成文件单个不超过 5 MiB，保存和下载链接有效期最长 24 小时。复杂 Office 排版、图表和动画以下载后在原生应用中的效果为准。
- **应用访问**：已发布应用的访问页面仍要求登录并属于相应工作空间；其他系统通过应用专属 API Key 接入。
- **系统时间**：统一使用中国标准时间（`Asia/Shanghai`，UTC+08:00），包括界面、公告日期选择、接口时间、工作流时间变量、日志与任务调度。数据库内部时间戳及运行截止时间继续按 UTC 保存和比较，对外时间包含 `+08:00`；历史记录不需要平移或迁移。
- **代码执行**：bash、Skill 脚本和文件渲染为可选隔离执行能力，依赖独立 OpenSandbox；未启用或控制面不可达时，普通聊天、知识库、远程 HTTP/SSE MCP 与说明型 Skills 仍正常运行，代码执行路径会明确失败提示而不会回退到业务宿主机。

## 技术架构

项目采用[分层模块化单体](docs/MODULAR_MONOLITH.md)：业务模块通过明确的公开用例接口协作，共用数据库与事务；API、后台任务和 Agent 执行进程使用同一套后端代码与版本。

```mermaid
flowchart LR
    Browser[Browser] --> Web[Next.js frontend]
    Web --> API[FastAPI API]
    API --> DB[("PostgreSQL 17 + pg_search")]
    API --> Redis[(Redis)]
    API --> Qdrant[("Qdrant derived vectors")]
    API --> Storage[("Shared upload storage")]
    Redis <--> Worker["Celery background worker + embedded Beat"]
    Redis <--> AgentWorker["Celery Agent worker (thread pool)"]
    Worker --> DB
    Worker --> Qdrant
    Worker --> Storage
    Worker --> Sandbox[OpenSandbox: Docker / optional Kata]
    AgentWorker --> DB
    AgentWorker --> Qdrant
    AgentWorker --> Storage
    AgentWorker --> Models[LLM providers]
    AgentWorker --> ToolRuntime[Unified Tool Runtime]
    ToolRuntime --> Sandbox
    ToolRuntime --> MCP[MCP servers]
```

| 层级 | 技术 |
| --- | --- |
| 前端 | Next.js 16、React 19、TypeScript、Bun、shadcn/ui、Tailwind CSS、React Flow |
| API | Python 3.11+、FastAPI、SQLAlchemy Async、Alembic |
| 异步执行 | Celery、Redis、PostgreSQL checkpoint 与事件 |
| 工具与 Skills | builtin / MCP 统一目录、不可变版本、授权、策略、调用账本与按需加载的技能包 |
| 检索 | PostgreSQL（文档、分段与评测）+ Qdrant（文档向量）、`pg_search` 0.25.2（Jieba/BM25）、RRF、可选 reranker |
| 部署 | 单机 Docker Compose、PostgreSQL 17 + `pg_search`、OpenSandbox；可选 Nginx、独立 Kata 执行主机，定制镜像以 digest 固定 |

## 快速开始

默认在一台服务器上用普通 Docker 部署完整核心服务，无需预先安装 OpenSandbox 或 Kata；隔离代码执行为可选能力，按需开启。服务器需要已安装并运行的 Docker Engine，以及 Docker Compose v2.23.1+；不需要 Python、Make、uv、Bun 或 Node.js。需要修改代码时使用[本地开发](#本地开发)中的 `make dev`。

### 1. 修改配置

仓库只维护根目录的一份 [`docker-compose.yml`](docker-compose.yml)，也可从 [Releases](https://github.com/IQZZ020501/NexaFlow/releases) 的附件下载对应版本。将该文件单独复制到服务器的空目录中即可首次部署，OpenSandbox 配置已内置，不依赖 `.env` 或其他配置文件。

先编辑文件顶部 `x-settings`：

| 配置 | 部署前填写 |
| --- | --- |
| `postgres-password` | 数据库强密码 |
| `admin-password` | 首次管理员登录密码（包含修复的新版本仅对空库首次启动生效） |
| `managed-user-password` | 当前固定旧镜像兼容项（填独立随机值）；升级到包含源码修复的新发布镜像后由应用忽略，新账号改为逐人生成 24 小时临时密码 |
| `sandbox-api-key` | 可选；默认留空则不启用沙箱。如需使用隔离代码执行，请自行生成随机密钥（无需申请），调用端和 OpenSandbox 服务端自动共用 |
| `public-app-url` | 用户实际访问的网站地址，如 `http://你的服务器IP:8080`，不带 `/api` 等路径 |
| `web-port` | `宿主端口:容器端口`，默认 `8080:3000`；按需修改左侧端口，并同步网站地址 |
| `environment` | HTTP 使用 `development`；配置好 HTTPS 反向代理后使用 `production` |

前三项必须分别生成独立随机值（启用沙箱时第四项也需生成独立随机值），可在服务器上分别执行 `openssl rand -hex 32`。只修改值，保留 `&postgres-password` 等 YAML anchor；对应服务会自动共用。替换所有 `CHANGE_ME`，妥善保存修改后的文件，避免提交真实凭据；自行设置的密码中的 `$` 按 Compose 规则写成 `$$`。当前仓库 `docker-compose.yml` 中的 `x-images.app` 仍指向已发布的旧镜像 digest，源码中的安全修复与「未配置沙箱密钥即可正常启动业务服务/Worker」的新行为均需重新构建并发布业务镜像、更新 `x-images.app`（`api`、`frontend`、`worker`、`agent-worker` 与 `migrate` 共用）后才会生效；仅拉取现存 digest 不会启用未发布修改（使用旧镜像时仍需填写 `sandbox-api-key` 并以 `--profile sandbox` 启动 `opensandbox`）。

管理员用户名、邮箱和显示名称可在同一文件的 `x-backend-environment` 中修改 `BOOTSTRAP_ADMIN_USERNAME`、`BOOTSTRAP_ADMIN_EMAIL`、`BOOTSTRAP_ADMIN_NAME`。管理员密码用于创建初始账号；包含修复的新版本通过 `bootstrap_state` 围栏仅对空库引导，重启不会重置已有密码或重新提升角色（当前默认固定的旧镜像尚未包含该围栏保护）；已有账号请在系统中修改密码。完整配置示例、HTTPS、升级凭据退役/本地运维恢复、反向代理 `X-Forwarded-For` 与限流边界见[单机安装](docs/DEPLOYMENT.md#单机安装)。

### 2. 拉取并启动

在 `docker-compose.yml` 所在目录执行核心服务（不含代码执行沙箱，适合纯对话、知识库、工作流与远程 HTTP/SSE MCP；需新版业务镜像支持）：

```bash
docker compose config --quiet
docker compose pull
docker compose up -d --wait
```

若已在顶部 `x-settings.sandbox-api-key` 填入随机密钥并需要开启隔离代码执行、bash 与技能脚本，使用 `sandbox` profile 拉取并启动：

```bash
docker compose --profile sandbox config --quiet
docker compose --profile sandbox pull
docker compose --profile sandbox up -d --wait
```

镜像地址和运行默认值直接写在 Compose，定制镜像采用 `名称:版本号@sha256:摘要`：版本号用于识别，摘要固定实际内容，支持 `linux/amd64` 和 `linux/arm64`。后续发布统一使用 `nexaflow-app`、`nexaflow-postgres`、`nexaflow-sandbox`，三者使用同一发行版本号；当前仓库配置仍引用已发布的兼容地址，应用与执行镜像为 `v0.1.0-alpha.5`，补充标签不会启用源码中的未发布修复。`pull` 会按所选模式拉取所需镜像，服务器无需构建。

新版本从 [Releases](https://github.com/IQZZ020501/NexaFlow/releases) 下载配套的 `docker-compose.yml` 与 `SHA256SUMS`；修改配置前可执行 `sha256sum --check SHA256SUMS` 核对原始附件。发布流程在三个镜像均可匿名读取、版本标签与摘要一致且具备双架构后生成附件，安装者无需手动复制摘要。发布维护方式见[镜像命名与发布](docs/DEPLOYMENT.md#镜像命名与发布)。

默认核心模式等待基础设施健康并执行一次性 `migrate` 迁移后，启动 **7 个常驻核心容器**：`api`、`frontend`、`worker`、`agent-worker`、`db`、`redis`、`qdrant`（加 1 个以 `Exited (0)` 结束的 `migrate`）。使用 `--profile sandbox` 时会额外预拉取辅助镜像（3 个以 `Exited (0)` 结束的一次性 `*-image` 容器）并启动第 **8 个常驻容器 `opensandbox`**；实际执行任务时另有临时沙箱和网络侧车。各服务由 Docker 独立管理生命周期、日志与健康检查，无需内联进程监督脚本。

按外部模型 API、少量知识库数据估算：单人轻量体验最低建议 **2 vCPU / 4 GB**（将 `OPENSANDBOX_MAX_SANDBOXES` 改为 `1`，避免批量解析和并行执行）；小规模完整使用推荐 **4 vCPU / 8 GB**（沙箱上限 `2`）；保留默认 `4` 台沙箱并发重任务时建议 **8 vCPU / 16 GB**。这些是容量建议，尚未在对应服务器规格上做满载验收。详见[资源容量说明](docs/DEPLOYMENT.md#资源容量)。

完成后访问 `http://你的服务器IP:8080`；健康检查在 `/health`，OpenAPI 在 `/docs`。默认管理员为 `admin`，使用顶部 `admin-password` 登录，首次登录必须修改密码。模型、SMTP 等产品设置登录后配置。`JWT_SECRET_KEY` 和 `MODEL_SECRET_KEY` 由应用首次启动生成并保存在 PostgreSQL，无需手填。

HTTP 网站保留 `environment: development`，使登录 Cookie 可通过 HTTP 工作；前端仍使用已构建的正式镜像。配置 HTTPS 反向代理后，同时把 `public-app-url` 改成 HTTPS 地址、`environment` 改成 `production`，再执行 `docker compose up -d --wait`，启用 Secure Cookie 和 HTTPS 校验。

### 3. 状态、日志与更新

```bash
docker compose ps -a
docker compose logs -f api frontend worker agent-worker
```

后台 Worker（`worker`）处理知识库、工具测试、邮件和清理，并内嵌唯一的 Beat，保持单实例运行（不要使用 `--scale worker=N`）；Agent Worker（`agent-worker`）保持独立线程池执行 Agent 与工作流对话，可直接按需横向扩容（`docker compose up -d --wait --scale agent-worker=N`）。

升级前备份修改后的 Compose、PostgreSQL 和上传目录，按发行说明更新配置，再执行相同的 `pull` / `up -d --wait`。保留自己的密码和网站配置。从先前合并 `app` 容器的旧拓扑升级时，先执行 `docker compose down --remove-orphans` 移除旧容器再启动，防止旧 Worker 与新服务同时消费任务或重复调度。停止服务：

```bash
docker compose down
```

数据保存在当前目录的 `deploy/data`，`down` 不删除它。不要在 PostgreSQL、Redis 或 Qdrant 运行时删除挂载目录；数据库迁移后的回滚需核对对应迁移的兼容要求。

### 单机隔离与网络

默认普通 Docker 沙箱保留资源、进程、TTL、`dns+nft` 默认拒绝和内网/metadata 阻断，但共享宿主内核。只有 OpenSandbox 控制面挂载 Docker socket，执行容器不接收业务数据目录或业务密钥。默认最多同时存活 4 台沙箱，可修改共享后端配置中的 `OPENSANDBOX_MAX_SANDBOXES`。

云安全组/外部防火墙只放行网站端口（默认 `8080`）和必要的运维端口。上游 OpenSandbox 会为临时沙箱动态映射宿主 `40000–60000` 端口，不要向公网放行这段端口或控制面 `8088`。数据库、Redis、Qdrant 不对外发布。

对不受信任的公网用户开放任意代码执行时，建议选用[独立 Linux/Kata 执行主机](deploy/opensandbox/README.md)，增加虚拟机隔离；它是可选方案，普通 Docker 验证不代表 Kata 已验收。详细配置见 [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)。

## 创建第一个应用

1. **登录并进入工作空间**：部署使用 Compose 中的管理员账号与 `admin-password` 登录；本地开发使用私有根 `.env` 的引导账号。首次登录修改密码，再选择或创建工作空间。
2. **接入模型**：在「模型」页添加对话模型并检查连接；所有成员可接入仅本人可见、可用和管理的个人模型，管理员还可选择向工作空间所有成员开放的共享模型。页面按「全部模型 / 我的模型 / 工作空间共享」筛选，使用范围创建后固定；已有模型继续共享。普通成员接入的服务须使用公网地址及本人凭据，管理员可接入内网服务。需要知识检索时再接入向量模型，需要图片生成时再接入生图模型。共享或发布的应用及知识检索应使用共享模型，个人模型不会随应用授权给其他用户；两种范围的 LLM 调用仍沿用现有工作空间 Token 额度。
3. **准备知识与工具**：按任务需要创建知识库、上传文档并等待向量化完成；在「工具」页配置 MCP 或导入 Skills，并为使用者授予相应权限。
4. **创建并调试**：在「应用」页创建 Agent，选择模型、填写系统提示词并按需关联知识库、工具与 Skills，在右侧调试区验证。需要固定执行流程时，创建工作流并在画布中连接节点。
5. **发布与交付**：发布后从「概览」获取访问链接或 API 文档。生成的文件可以直接下载；支持的格式可点击文件卡片，在右侧预览并继续对话。

## 本地开发

本地开发需要 Docker、Docker Compose v2.23.1+、Python 3.11+、[uv](https://docs.astral.sh/uv/)、Bun 1.3+ 和 GNU Make。macOS 与 Linux 直接在仓库根目录运行：

```bash
# 默认仅启动核心开发环境（跳过执行镜像构建与本地 OpenSandbox）
make dev

# 需要本地代码执行、bash 与技能脚本测试时开启本地 OpenSandbox
make dev-sandbox
```

首次运行会自动创建私有 `.env`（权限 `0600`）、生成缺失的本地密钥、同步后端/前端依赖、构建 PostgreSQL 镜像、启动 PostgreSQL/Redis/Qdrant，并应用 Alembic 迁移。`OPENSANDBOX_URL` 在 `.env.example` 中默认留空：仅当使用 `make dev-sandbox`（或传入 `--sandbox`）、或在 `.env`/环境变量中显式配置了 `OPENSANDBOX_URL`/`OPENSANDBOX_HOSTS` 时，才会构建执行镜像并接入 OpenSandbox；调试已配置外部控制面时也可传 `uv run --project backend python scripts/dev.py --no-sandbox` 临时禁用沙箱。当 `.env` 中 `BOOTSTRAP_ADMIN_PASSWORD` 为空或仍为旧模板值 `NexaFlow@123..` 时，`make dev` 会自动生成独立随机初始管理员密码写入私有根 `.env`（查看其中的 `BOOTSTRAP_ADMIN_PASSWORD` 获取）；若数据库已有初始账号，修改 `.env` 不会重置其密码。后续启动仅在对应镜像不存在或构建输入变化时重新构建；需要显式重跑镜像构建时使用 `make dev-rebuild`。随后由同一终端统一托管 API、Celery Worker 与前端（启用本地沙箱时一并托管 OpenSandbox），日志带进程前缀。开发配置保存在 `~/.local/share/nexaflow-opensandbox`，不会覆盖已有配置。

带级别的运行日志默认仅显示 WARNING、ERROR 和 CRITICAL，启动进度、编译输出与异常堆栈继续显示。需要查看 INFO 日志时，可运行 `LOG_LEVEL=INFO make dev`，或在私有 `.env` 中设置 `LOG_LEVEL=INFO`；命令行环境变量优先。

启动完成后访问 <http://localhost:3000>；API 健康检查和文档分别位于 <http://localhost:8000/health> 与 <http://localhost:8000/docs>。按 `Ctrl+C` 会停止本次托管的进程（含本地 OpenSandbox，如已启动）、API、Worker 和前端，但保留基础容器及数据，便于下次快速启动。若本地 OpenSandbox 已在运行且密钥匹配，启动器会直接复用。

默认端口被其他开发进程占用时，可用一次性的 `NEXAFLOW_DEV_API_PORT=8001 NEXAFLOW_DEV_FRONTEND_PORT=3001 make dev` 启动；前端代理会自动指向对应 API 端口。

开发启动器会将实际前端地址传给后端作为 `PUBLIC_APP_URL`，供浏览器 OAuth 等回调使用；显式设置该环境变量时保留配置值。滴答清单点击「安装」即可在浏览器登录，无需另填 SMTP 站点地址或应用凭据。

`bun run dev` 和 `bun run build` 会自动构建 PDF/Office 预览所需的本地静态资源。开发期间只修改文件预览器时，在 `frontend/` 运行 `bun run build:file-preview` 刷新资源。

本地 `--development` OpenSandbox 使用普通 Docker，隔离边界与默认单机部署一致；需要 VM 隔离时选用独立 Linux/Kata 执行主机。原生 Windows 不支持，请在 WSL2 中运行。需要单独调试 API 或 Worker 时，仍可分别使用 `cd backend && make dev` 和 `cd backend && make worker`。

## 仓库结构

```text
NexaFlow/
├── docker-compose.yml  唯一的单机部署配置
├── backend/    FastAPI API、服务、能力适配器、Celery 与 Alembic
├── frontend/   Next.js App Router、页面组件、API 客户端与三语词典
├── sandbox/    OpenSandbox 独立执行镜像、任务协议与文件处理指南
├── deploy/     Dockerfile、OpenSandbox 可选配置与 Nginx 示例
├── docs/       模块、产品与工程文档
├── scripts/    仓库辅助脚本
└── .github/     CI 工作流（Compose 校验与前后端套件）
```

后端依赖方向和模块索引见 [docs/INDEX.md](docs/INDEX.md)，运行时与部署细节见 [backend/README.md](backend/README.md) 和 [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)。

## 文档导航

| 需要了解 | 文档 |
| --- | --- |
| 模块职责与代码入口 | [文档索引](docs/INDEX.md) |
| 整个项目的架构与模块边界 | [模块化单体](docs/MODULAR_MONOLITH.md) |
| 业务服务部署、配置与数据存储 | [部署说明](docs/DEPLOYMENT.md) |
| 独立执行主机、镜像与网络策略 | [OpenSandbox 部署](deploy/opensandbox/README.md) |
| Agent 运行、持久化与恢复 | [Agent 运行时](docs/AGENTS_RUNTIME.md) |
| 知识导入、检索与评测 | [知识库](docs/KNOWLEDGE.md) |
| 工作流节点与执行语义 | [工作流说明](docs/WORKFLOWS.md) |
| 技能包格式、授权与脚本执行 | [Skills](docs/SKILLS.md) |
| 模型供应商与适配方式 | [模型接入矩阵](docs/model-providers.md) |
| 飞书、钉钉、企业微信登录 | [企业身份接入](docs/ENTERPRISE_IDENTITY.md) |
| 前端路由、交互与文件预览 | [前端模块](docs/FRONTEND.md) |

## 测试

后端（套件按功能分包，模块名形如 `tests.<feature>.<module>`；完整清单见 `AGENTS.md`）：

```bash
cd backend
uv run python -m compileall -q app tests
uv run python -m tests.smoke.test_main
uv run python -m tests.knowledge.knowledge
uv run python -m tests.knowledge.unit
uv run python -m tests.agents.agents
uv run python -m tests.agents.unit
uv run python -m tests.workflows.workflows
uv run python -m tests.tools.tools
uv run python -m tests.infra.architecture
```

后端完整覆盖率 gate（97%）：

```bash
cd backend
COVERAGE_JOBS=1 make coverage
```

前端：

```bash
cd frontend
bun run typecheck
bun run lint
bun test --parallel
bun run build
```

沙箱：

```bash
uv run --project sandbox python -m sandbox.tests
bash sandbox/run_coverage.sh
make sandbox-image
docker run --rm --network none --read-only --user 65532:65532 \
  --cap-drop ALL --security-opt no-new-privileges:true --memory 512m --pids-limit 96 \
  --tmpfs /tmp:rw,nosuid,nodev,size=64m,mode=1777 \
  --entrypoint /opt/nexaflow/.venv/bin/python \
  ${OPENSANDBOX_IMAGE:-nexaflow/execution:local} -I /opt/nexaflow/self_check.py
```

执行镜像自检及真实 OpenSandbox 检查见 [部署说明](deploy/opensandbox/README.md)。
根目录开发与部署入口检查：`uv run --project backend python -m unittest scripts.dev_test scripts.compose_test`，该命令也在 CI 中执行。
完整 CI 套件以 [.github/workflows/ci.yml](.github/workflows/ci.yml) 为准。

## 安全说明

- API 与内嵌 Beat 的 Worker 必须连接同一 PostgreSQL、Redis、Qdrant，并共享上传存储和加密密钥；不要同时运行第二个 Beat。
- 受管新账号使用逐人生成的 24 小时临时密码且首次登录必须修改；前置反向代理必须覆写 `X-Forwarded-For` 为真实客户端地址，并精确限定可信代理 IP（勿信任全部来源或共享 NAT），详见 [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)。
- 远程 MCP 默认拒绝私网与回环地址；只有明确可信的部署才应启用 `MCP_ALLOW_PRIVATE_NETWORKS`。
- bash、文件渲染与 Skill 脚本通过统一 execution port 执行；业务 Worker 无 Docker socket、namespace 特权或本地运行器回退。
- HTML 与 Office/PDF 预览在不透明源的 sandbox iframe 中运行；渲染器使用本地静态资源，不向第三方预览服务发送文件或下载凭据。
- 默认单机执行平面使用普通 Docker + `dns+nft`、持久化元数据与不可变镜像 digest；网络策略不满足要求时失败关闭。Kata 是可选的 VM 隔离方案，普通 Docker 测试不能替代 VM 隔离验收。
- 不要提交根目录 `.env`、模型凭据或其他真实密钥。

## 贡献

`main` 分支受保护，变更通过 Pull Request 合入。提交信息和 PR 标题使用 Conventional Commits：

```text
<type>(<scope>): <summary>
```

开始贡献前请阅读 [AGENTS.md](AGENTS.md)，并确保受影响模块的最小测试、静态检查和构建检查通过。

## 许可证

本项目基于 [GNU General Public License v3.0](LICENSE) 发布。内置数据库镜像使用的 `pg_search` Community 扩展采用 AGPLv3，第三方组件仍保留各自许可条款；部署前请查阅 [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)。

## 界面截图

以下截图于 **2026-10-16** 从当前前端代码运行的桌面界面截取，使用本地演示数据。示例会话与文件内容用于展示交互，未调用真实模型；不包含真实业务数据或 API Key。

### Agent 构建与调试

配置模型、提示词、知识库、工具和 Skills，并在同一页面查看对话与工具执行过程。

![Agent 构建与调试：左侧配置，右侧展示示例对话和文件卡片](docs/assets/agent-builder.png)

### 对话中的文件预览

点击文件卡片后，右侧显示预览，左侧仍可继续输入。下图展示 HTML 简报；PDF、Word、Excel 和 PPTX 共用文件预览面板。

![文件侧栏预览：左侧继续聊天，右侧查看产品发布简报](docs/assets/agent-file-preview.png)

### 知识库文档管理

集中查看文档、分段数量和向量化状态，并进入后台任务、检索评测与设置。

![知识库文档管理：文档列表、向量化进度和文档操作](docs/assets/knowledge-base-documents.png)

### Skills 与工具

工具页统一提供 Skills 和 MCP 入口；内置 Skills 可生成 Word、PDF、Excel 和 PPTX，也可新建或导入工作区技能包。

![工具目录：四个内置文件生成 Skills 与工作区 Skills 入口](docs/assets/tools-skills.png)

### 模型供应商

按供应商选择模型接入方式，再填写模型标识、连接地址与凭据；完整支持范围见[模型接入矩阵](docs/model-providers.md)。

![模型接入：供应商选择窗口](docs/assets/model-provider-selection.png)

### 应用发布与 API

在应用概览中获取访问链接、打开接口文档并管理独立 API Key。截图中的地址仅为本地演示地址。

![应用发布：公开访问链接、API 地址和密钥管理入口](docs/assets/application-publishing.png)

### 工作空间管理

按团队或业务场景划分工作空间，管理成员、资源授权和审计，并从系统管理入口配置企业登录、邮件与会话安全。

![系统管理：工作空间列表及管理导航](docs/assets/workspace-management.png)
