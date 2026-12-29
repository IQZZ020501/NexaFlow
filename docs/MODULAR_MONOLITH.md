# 分层模块化单体

NexaFlow 采用分层模块化单体（Layered Modular Monolith）：按业务职责划分模块，在同一个后端产品中通过 Python 接口协作，共用 PostgreSQL、事务和发布版本。前端独立使用 Next.js；根 Compose 分别运行 API、前端、后台 Worker 和 Agent Worker，依赖 PostgreSQL、Redis 和 Qdrant。部署须提供 OpenSandbox，单机默认启动本地控制面，也可配置外部主机。纯模型对话、知识检索和远程 MCP 无需创建沙箱。部署配置见[部署说明](DEPLOYMENT.md)。

## 代码组织与调用方向

保留 `app/<技术层>/<业务特性>/` 的现有目录。模块边界由公开接口、允许的依赖和自动检查约束。

```mermaid
flowchart TD
    HTTP[api/v1 HTTP 路由] --> API[application 公开用例接口]
    API --> Impl[application 模块内部编排]
    Impl --> Domain[domain 业务服务]
    Impl --> Ports[ports 能力契约]
    Domain --> Ports
    Impl --> Repo[infra/db/repositories 仓储]
    Domain --> Repo
    Repo --> DB[(共享 PostgreSQL)]
    Repo --> Entities[entities 纯实体]
    Ports -. 工厂组合 .-> Adapters[adapters 能力实现]
    Tasks[tasks Celery 入口] --> Bootstrap[bootstrap 运行派发组合]
    Bootstrap --> Impl
```

- `api/` 处理 HTTP、请求校验和依赖，调用公开用例；现存的直达领域或基础设施调用仍按原有规则逐步收敛。
- `application/` 编排用例。跨特性调用必须使用登记的公开接口及其 `__all__`，并在依赖表中声明。
- `domain/` 保存业务规则和领域服务。各领域之间可以协作，领域层特性依赖必须无环；不能反向引用应用层、HTTP 路由、任务入口或具体适配器。
- `entities/` 保存不依赖框架的 dataclass；`schemas/` 保存 Pydantic 请求和响应契约。
- `infra/db/repositories/` 负责 ORM 与实体映射、持久化操作；用例和领域服务协调现有 `AsyncSession` 事务。ORM 仍保留在各领域的 models 文件。
- `ports/` 定义可替换能力；适配器工厂保留函数内组合。统一 Tool 的值对象与协议位于 `ports/tools.py`，Run 入队能力位于 `ports/runs.py`。
- `adapters/` 实现端口并组合基础设施，不在运行时导入 `domain/`、`schemas/` 或 `application/`；既有模型类型标注例外以架构守卫为准。
- `bootstrap/runs.py` 组合 Agent 与 Workflow 的执行器；任务入口调用它，用例通过入队端口发布任务。既有队列名、任务名、eager 执行和恢复语义保持一致。

这套约束覆盖用例公开边界、技术分层及应用层和领域层各自的循环依赖。领域服务仍沿用现有 FastAPI 异常、schemas 和仓储调用方式；数据库也仍由产品统一管理，没有逐模块私有数据库或独立部署约定。

## 模块职责

公开入口和允许的依赖以 `backend/scripts/module_boundaries.py` 为准；各入口的静态 `__all__` 是可被 HTTP 和其他应用模块使用的名称。

| 模块 | 职责 / 主要公开入口（相对于 `app/application/`） |
| --- | --- |
| agents | Agent 管理与执行；`agents/__init__.py`、`agents/integration.py`、`agents/runs/session.py` |
| workflows | Workflow 定义、版本与运行；`workflows/definitions/service.py` 用例门面 |
| tools | 工具目录、策略与统一调用账本；`tools/__init__.py`、`tools/runtime/service.py` 等 |
| weixin | 微信 iLink 个人授权与消息收发，复用已发布 Agent 的运行流程。`weixin/__init__.py` 提供绑定接口，`bootstrap/weixin.py` 在 API 进程中启动轮询。 |
| agent_skills | Skill 包、固定版本加载、脚本与依赖安装；`agent_skills/__init__.py` 及专门的能力入口 |
| knowledge | 知识库和文档生命周期、检索；`knowledge/{documents,retrieval}/service.py` |
| projects | 对话文件持久化、公开 Agent 个人项目及运行时工作区；`projects/{service,chat,runtime}.py` |
| artifacts | 生成物存储、授权下载、工作区文件；`artifacts/{service,workspace}.py` |
| models | 注册模型与配置管理；`models/service.py` |
| identity | 用户、登录、会话、邀请、找回密码、企业身份；`identity/` 各用例服务 |
| workspaces / teams | 工作空间上下文、成员与团队；`workspaces/service.py`、`teams/__init__.py` |
| governance | 配额、治理设置与健康检查；`governance/service.py` |
| resource_folders | 资源文件夹；`resource_folders/service.py` |
| announcements | 公告、消息和通知流；`announcements/__init__.py` |
| automations / notifications | 定时与 Webhook 触发、执行回执和个人任务通知；各模块 `__init__.py` |
| memories | 用户记忆管理与提取；`memories/__init__.py`、`memories/extraction.py` |
| audit / analytics | 审计、系统日志和使用分析；各模块门面及 `audit/system_logs.py` |
| email | SMTP 配置及可恢复邮件投递；`email/{smtp,delivery}.py` |
| publications | 共用的发布上下文、发布者有效性和工作空间成员校验；`publications/service.py` |
| embeds | 网站嵌入、访客与登录会话、受限的应用运行入口；`embeds/service.py` |
| chat_completions | OpenAI Responses 与 Chat Completions 共用发布应用鉴权和执行。响应续跑在 RunState 锁下用事件关联各轮响应，入口为 `chat_completions/__init__.py` |
| uploads | 共用的临时上传、解析和访问控制；`uploads/service.py` |
| runs | 共享 Run 取消、反馈和租约心跳；`runs/{lifecycle,feedback,leases}.py` |

共享职责有明确的归属：

- Workflow 调用 Agent 使用 `agents/integration.py`，不导入 Agent 执行器和工具构建器的内部文件。
- 发布访问和生成物下载通过 `publications` 解析发布上下文，上传归 `uploads`，避免基础模块反向依赖 Agent / Workflow 的用例实现。
- 模型配置指纹归 `domain/models/runtime.py`；已授权 Skill 目录文本归 `domain/agent_skills/catalog.py`。
- 应用创建与 Workflow 编辑共用的默认图及规范化哈希归 `domain/applications/definitions.py`，无需装载 Workflow 执行引擎。
- 上传持久清理归 `domain/uploads/service.py`；原有 `workflow_uploads` 数据表、清理意图和 Beat 恢复链保持兼容。

## 应用服务与能力接入

应用服务协调权限、跨模块流程、审计和事务；HTTP 路由只负责请求、依赖与响应。大的用例包按 access、runs、tools 等职责拆分，以门面保持公开入口稳定。Workflow 使用 `agents/integration.py` 调用 Agent；统一工具的审批、幂等、租约与结果保存由 `application/tools/runtime/service.py` 编排。

业务层通过 `ports/` 的 Protocol、委托函数和工厂访问可替换的能力。工厂是实现选择的组合点，更换供应商或执行平台应只影响适配器及对应工厂。端口按能力分别导入，`ports/__init__.py` 不汇总导出全部契约。

| 能力 | 契约位置（相对于 `backend/app/`） | 当前实现或归属 |
| --- | --- | --- |
| 模型、向量化、重排、视觉与生图 | `ports/llm.py` | `adapters/llm/`；供应商与输出预算见[模型接入](model-providers.md) |
| 向量存储 | `ports/vector_store.py` | `adapters/rag/vector_store.py`，当前使用 Qdrant |
| MCP 与令牌交换 | `ports/mcp.py`、`ports/oauth.py` | `adapters/mcp/`；授权和长任务见 [MCP](MCP.md) |
| 私有代码执行 | `ports/execution.py` | `adapters/execution/`；独立运行代码在 `sandbox/runtime/` |
| 企业身份 | `ports/enterprise_identity.py` | `adapters/identity/`；配置见[企业登录](ENTERPRISE_IDENTITY.md) |
| 公告实时投递 | `ports/announcements.py` | `adapters/announcements/` |
| 统一 Tool 与 Run 入队 | `ports/tools.py`、`ports/runs.py` | Tool 适配器归 `application/tools/runtime/adapters/`，Worker 派发归 `bootstrap/runs.py` |

文档解析、QA 导入和检索评分由知识域拥有；检索编排在 `application/knowledge/retrieval/service.py`。这些纯算法与校验不需要额外的能力端口。模型凭据规范化与供应商目录由 `application/models/registry.py` 直接组合既有 LLM 模块，这是明确保留的组合例外，不能推广为其他业务模块直达适配器的惯例。

## 基础设施与持久化

`infra/` 提供配置、数据库、队列、存储、安全和观测能力，业务编排归应用层，状态规则归领域层。

- **配置与密钥**：稳定运行默认值在 `infra/config/settings.py`；本地开发读取私有根 `.env`，部署由根 Compose 显式注入配置。`infra/security/keyring.py` 从 `platform_secrets` 解析部署密钥，缺失才创建，已有值永远优先且不改写。密码、JWT、限流和加解密归 `infra/security/`，不在日志中输出密钥。
- **数据库与实体**：`infra/db/session.py` 提供异步会话，Worker 拒绝内存 SQLite。ORM 留在各领域的 models 模块，跨领域共享 ORM 在 `domain/platform/`；业务服务使用 `entities/` 的 dataclass。仓储通过 `infra/db/mapping.py` 映射 ORM 与实体，拥有 `add/delete/refresh/flush`；应用层和领域服务协调 `commit/rollback`。手写 SQL 按特性放入 `infra/db/sql/`，参数绑定留在 Python。
- **任务与恢复**：`infra/queue/celery.py` 注册 `tasks/` 入口，每个 Worker 进程通过 `tasks/runtime.py` 共享任务事件循环。`background` 只消费后台队列并运行唯一 Beat；`agents` 使用线程池消费 Agent 队列，不启动 Beat；`all` 用于本地混合运行。阻塞操作需卸载到线程，清理与重派发依赖持久意图和租约，具体边界见[运行可靠性](RUN_RELIABILITY.md)。
- **存储**：`infra/storage/object_storage.py` 定义知识原件、资产和临时上传的存储接口，支持本地目录与私有 S3；解析需要本地文件时通过有界 materialize，不要求所有实现提供本地路径。S3 健康探针实际写入、回读并清理对象。API 与 Worker 共享相同存储和 Qdrant 配置，迁移操作见[私有对象存储与迁移](DEPLOYMENT.md#私有对象存储与迁移)。会话工作文件和生成物的字节另存 PostgreSQL，身份与恢复见[对话文件](PROJECT_FILES.md)。
- **日志与实时更新**：`infra/observability/` 统一结构化日志、内部/上游错误分类、脱敏系统日志和 OTLP 追踪；端口异常的公共基类在 `ports/errors.py`。Redis 实时流用于答案增量和消息提示，持久状态仍以数据库为准。系统 SMTP 通过 `infra/email/` 发送，投递意图与恢复由邮件用例管理。
- **执行与时间**：执行生命周期通过 execution port 交给 OpenSandbox；旧 DOCX/PDF/XLSX 渲染契约由 `infra/sandbox/client.py` 保留，新任务使用 bash 或 Skill 脚本，无宿主执行回退。共享 UUID、UTC 时间和应用时区 `Asia/Shanghai` 在 `entities/defaults.py`；Windows 的异步运行兼容在 `infra/runtime/`。

`backend/alembic/env.py` 注册模型并加载数据库配置，`alembic/versions/` 保留完整升级链。移除某项功能不代表其历史迁移可以删除；当前 head 与升级命令以[后端 README](../backend/README.md#数据库迁移)为入口。涉及数据清除或不可逆降级的步骤须查看对应功能文档，不能只回滚应用镜像。

## 开发与检查

新增业务特性时，沿用现有分层目录和仓储模式，登记公开接口与允许依赖。已有模块增加公开函数时，把它加入对应入口的 `__all__`；实现细节留在模块内部。共享职责应归属到实际拥有它的模块。

在 `backend/` 运行：

```bash
uv run python -m tests.infra.architecture
uv run python scripts/dependency_matrix.py --check
uv run python scripts/dependency_matrix.py --json /tmp/nexaflow-dependencies.json
```

架构套件已由现有 CI 执行，检查内容包括：

1. 分层依赖、纯实体的框架隔离，以及精确列出的既有模型供应商组合例外。
2. HTTP 和应用模块对其他应用模块的公开入口、导出名称及依赖声明；禁止通配导入绕过边界。
3. 应用层特性之间、领域层特性之间各自的循环依赖。
4. 公开入口可以导入、导出名称实际存在、新应用模块已登记。
5. 分析器回归：完整路径、相对导入、函数内导入、字面量动态导入、模块别名和语法错误。`TYPE_CHECKING` 导入不计为运行时依赖。

这是静态检查，不推断通过反射或计算字符串构造的动态调用。任务入口和 bootstrap 可以组合内部执行器；端口工厂的延迟适配器导入及 Run 派发委托是明确的组合点，不构成业务模块通用例外。

改动对应业务后，还应运行相应的 `tests.<feature>.<suite>` 回归。模块整理不改变租户隔离、授权、不可变快照、统一 Tool 账本、Run 租约和清理恢复约束；涉及这些行为时使用已有端到端测试验证。

本地启动、编译与检查命令集中在[后端 README](../backend/README.md)，测试套件范围见 `backend/scripts/coverage.py` 和 [CI 配置](../.github/workflows/ci.yml)。配置、存储和日志回归归 `tests.infra`，身份与平台规则分别归 `tests.identity`、`tests.platform`，能力调用按对应特性选择套件。文档保留职责、关键入口和行为契约，完整文件列表直接查看所属源码目录。
