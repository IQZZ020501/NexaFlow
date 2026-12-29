# NexaFlow Backend

FastAPI 后端，使用 Python >=3.11、SQLAlchemy `AsyncSession`、PostgreSQL、Celery、Redis 和 Qdrant。整体采用[分层模块化单体](../docs/MODULAR_MONOLITH.md)，代码入口见[文档索引](../docs/INDEX.md)。

## 本地开发

完整开发环境从仓库根启动：

```bash
make dev
```

该入口准备依赖、私有根 `.env`、基础设施和数据库迁移，再统一托管 API、Worker 和前端。只调试后端时，在 `backend/` 运行：

```bash
make dev
```

后端入口使用仓库根 `.env`，不创建第二份环境文件。部署使用根 `docker-compose.yml` 显式配置，见[部署说明](../docs/DEPLOYMENT.md)。

开发 API 仅监听 `backend/app/` 下的 Python 文件。热重载时消息中心的 SSE 连接会结束并由浏览器自动重连。其他请求仍有 5 秒退出时间，超时后 Uvicorn 会记录并取消未完成的请求。

Windows 上异步 psycopg 需要 Selector 事件循环。开发入口已自动指定，手动启动 Uvicorn 时请使用 `uv run uvicorn app.main:app --loop asyncio:SelectorEventLoop`。

## 后台任务

在 `backend/` 启动本地混合 Worker：

```bash
make worker
```

根目录的 `make dev` 和这里的 `make worker` 都通过 `scripts/dev_worker.py` 监听 `app/` 下的 Python 文件及 `scripts/worker.py`。连续保存会合并。旧 Worker 完成正在执行的任务并退出后，才会启动新的 Worker 和内嵌 Beat。若重载时出现导入错误，修复后再次保存即可重试。直接运行 `uv run python scripts/worker.py` 和 Compose 部署均不启用热重载。

`scripts/worker.py` 支持以下角色。

| 角色 | 队列与调度 |
| --- | --- |
| `all`（默认） | 消费 `celery`、`agents-legacy`、`agents-v2`，内嵌 Beat，用于本地开发 |
| `background` | 只消费 `celery`，内嵌唯一 Beat |
| `agents` | 消费两个 Agent 队列，使用线程池，不启动 Beat |

按角色启动示例：`uv run python scripts/worker.py --role agents`。Compose 的 `worker` 和 `agent-worker` 容器分别运行 `background` 和 `agents` 角色；`worker` 保持单例，`agent-worker` 可独立扩容，见[部署说明](../docs/DEPLOYMENT.md)。

API 和 Worker 必须共用 PostgreSQL、Redis、`KNOWLEDGE_STORAGE_DIR` 和 `QDRANT_URL`。生产环境还需配置 OpenSandbox，供 bash、文件渲染、Skill 脚本和集成 CLI 使用。执行面不可用时，业务进程会拒绝相关操作，不会在宿主机执行命令。

默认单机 Compose 通过健康检查等待 OpenSandbox 完成认证。生产环境显式设置 `OPENSANDBOX_HOSTS` 时，API 在启动阶段并发检查清单内的控制面。总时限为 3 秒，任一主机使用对应密钥返回有效的沙箱列表即可启动。若全部失败，请检查主机地址、密钥和网络连接。开发及测试环境跳过这项 API 启动检查。详见[执行主机配置](../docs/EXECUTION_HOSTS.md)和 [OpenSandbox 部署检查](../deploy/opensandbox/README.md)。

macOS 的 Worker 入口会在 Celery 启动前将当前系统 HTTP/HTTPS 代理保留到子进程环境，避免 Celery 的代理检测兼容措施使模型请求意外直连。已有代理和 `no_proxy` 环境设置优先；不会修改系统设置或 `.env`，Linux/Windows 保持原有行为。修改系统代理后需重新启动 Worker。

## 数据库迁移

在 `backend/` 运行：

```bash
uv run python -m alembic heads
uv run python -m alembic history
make migrate
```

历史迁移是新安装和已有数据库升级的一部分，应与代码一起保留。生产由 Compose 的一次性 `migrate` 服务执行升级，应用等待其成功后启动。

## 常用检查

以下命令均在 `backend/` 运行：

```bash
uv run python -m compileall -q app tests main.py
uv run python scripts/dependency_matrix.py --check
uv run python -m tests.smoke.test_main
uv run python -m tests.infra.architecture
```

按改动运行 `uv run python -m tests.<feature>.<suite>`；套件清单见 `scripts/coverage.py`，CI 范围见 [ci.yml](../.github/workflows/ci.yml)。完整覆盖率使用 `make coverage`，当前后端门槛为 97%。真实模型评测的参数与数据集见 [Agent 评测用法](../docs/AGENT_EVALUATION.md)。
