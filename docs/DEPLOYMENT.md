# DEPLOYMENT 模块（deploy/、scripts/、仓库根）

## 职责

全栈部署拓扑：docker-compose 编排 PostgreSQL/Redis/Qdrant/API/Celery/前端；镜像构建（uv / bun 多阶段）；可选 Nginx 反向代理；仓库 Git hooks 启用脚本。

## 文件清单

### 部署拓扑与 deploy/

- 根 `docker-compose.yml` — 唯一 Compose 文件，内置单机设置、各镜像的版本标签和必选的 OpenSandbox 控制面。`docker compose pull` 拉取全部镜像，控制面通过鉴权检查且一次性 `migrate` 成功后启动独立的 `api`、`worker`、`agent-worker` 与 `frontend` 服务
- `deploy/opensandbox/README.md` / `configure.py` — 可选独立执行主机与私有配置生成；该生成器默认 Kata + dns+nft，缺少 Kata 不自动回退
- `deploy/nginx/default.conf` — 可选反向代理：`/api/`、`/v1/` 与 `/health` 到 API，前端静态资源带缓存头转发 Next.js
- `deploy/dockerfiles/app.Dockerfile` — 多阶段业务镜像，API/两个 Worker/前端复用；不含沙箱源码
- `deploy/dockerfiles/sandbox.Dockerfile` — 独立构建 Python/Node 执行镜像，由 OpenSandbox 按需创建隔离执行容器
- `deploy/dockerfiles/postgres.Dockerfile` — PostgreSQL 17 + `pg_search` 0.28.3 + `pgvector` 1.0.0 定制镜像；扩展安装包按架构校验 SHA256，pgvector 的固定包版本从 PostgreSQL 官方归档获取，避免滚动 APT 索引淘汰旧版本导致重建失败
- [`deploy/vendor-images.toml`](../deploy/vendor-images.toml) 固定源码开发和下次发行使用的 Redis 8.12.2、Qdrant 1.21.0、OpenSandbox 1.3.1 服务和两个侧车的多架构镜像摘要。发行脚本只将版本标签写入预拉取引用和内联 TOML。已发布的单文件 Compose 可独立运行。

### scripts/

- `scripts/dev.py` — 根 `make dev` / `make dev-rebuild` 的本地开发监督器。`make dev-sandbox` 是 `make dev` 的兼容别名。首次运行创建私有 `.env`，按输入指纹构建本地 PostgreSQL 和执行镜像，迁移并托管 OpenSandbox 与开发进程。本地控制面默认启用，旧配置中的空 URL 自动使用回环地址。已配置外部执行主机时复用该主机，控制面不可用时启动失败。仅在隔离测试中可传 `--no-sandbox` 跳过执行环境。基础设施从唯一 Compose 渲染后在内存中覆盖本地数据库凭据、镜像和回环端口，再通过 stdin 交给 Compose，不生成第二份配置文件
- `scripts/dev.py --infrastructure-only` — `cd backend && make dev` 复用的基础设施入口，不启动前端或 OpenSandbox
- `scripts/dev_daemon.py` — 后台开发进程的启动、就绪通知和停止请求
- `scripts/dev_test.py` / `scripts/compose_test.py` — 开发入口、配置隔离及单文件拆分容器拓扑的回归测试，CI 调用
- `scripts/release.py` / `scripts/release_test.py` — 检查已发布镜像的版本标签、摘要及双架构，使用唯一 Compose 模板生成发行附件与校验文件；不构建、推送镜像或启动服务
- `scripts/setup-hooks.sh` — 设置 `git config core.hooksPath .githooks` 启用仓库 Git hooks

### 仓库根

- `README.md` — 开发、部署、验证入口
- `Makefile` — 根开发命令 `make dev` / `make doctor` / `make dev-daemon` / `make stop` / `make dev-sandbox` / `make dev-rebuild` / `make sandbox-image`
- `.env.example` — 宿主机本地开发的唯一环境变量模板；单机部署直接编辑 Compose，不依赖 `.env`
- `.githooks/` — 仓库 Git hooks（`pre-commit`，由 `scripts/setup-hooks.sh` 启用）
- `.dockerignore` — 镜像构建上下文裁剪（同时是 `dev.py` 的镜像构建输入）
- `.github/workflows/ci.yml` — CI：校验唯一 Compose 与开发入口，运行前后端套件
- `.github/workflows/release.yml` — 从通过 CI 的 `main` 手动发布三种双架构镜像及匹配的 Compose / SHA256SUMS；已有版本禁止覆盖
- `.gitignore` — 忽略规则（Python/Node 产物、虚拟环境、日志、.env、`deploy/data/`、`docs/local/`、`.agents/`、`coverage/`、.codegraph、.playwright-cli/ 等）
- `.playwright-cli/` — Playwright 浏览器自动化运行产物目录（已被 gitignore 忽略）

## 本地开发与诊断

在仓库根目录执行下列命令。原生 Windows 请使用 WSL2。

| 命令 | 用途 |
| --- | --- |
| `make doctor` | 只读检查本地工具、Docker Engine、Compose 模板、环境配置、OpenSandbox 配置以及 API 和前端端口。失败返回非零退出码。 |
| `make dev` | 前台运行。用 Ctrl+C 退出。 |
| `make dev-daemon` | 后台运行同一套开发服务。等待 API 健康检查、前端就绪且受管进程仍存活后返回。每个工作树只允许一个后台实例。 |
| `make stop` | 请求本工作树的后台开发监督器关闭它启动的本机进程。重复执行安全。 |

诊断不写入配置、不启动服务、不拉取镜像，也不会向远程沙箱发送请求。它检查的是新启动条件，已有服务占用端口也会被报告。首次运行缺少 `.env` 时先检查模板。启动失败时自动运行同样的检查，先看出错步骤和服务状态，再按提示排查。诊断通过仍需在启动时验证真实服务连接和迁移。

后台日志写入 `deploy/data/dev/supervisor.log`，权限为 `0600`，每次新启动覆盖。可用 `tail -f deploy/data/dev/supervisor.log` 查看。日志可能含子进程输出，请勿直接公开。运行期间请保留同目录下的控制文件，监督器使用文件锁和停止标志，不通过 PID 或端口查杀进程。

`make stop` 保留前台进程、独立启动或复用的 OpenSandbox 和 Compose 中的 PostgreSQL、Redis、Qdrant。遇到安装、构建或迁移中的命令，监督器会等当前步骤结束再停止。等待超过 60 秒时命令返回失败，停止请求仍有效。

## 配置归属

### 单机安装

服务器需要 Docker Engine 和 Docker Compose v2.23.1+。首次安装可将仓库根目录的 [docker-compose.yml](../docker-compose.yml) 复制到独立的空目录。首行注明发行版本，文件中已内置 OpenSandbox 配置，无需 `.env`、源码或 Python。指定版本安装时，请从 [Releases](https://github.com/IQZZ020501/NexaFlow/releases) 下载对应的 `docker-compose.yml` 与 `SHA256SUMS`，在编辑前运行 `sha256sum --check SHA256SUMS`。

#### 1. 设置凭据和网站地址

编辑文件顶部的 `x-settings`：

| 配置 | 是否需要修改 | 填写方式 |
| --- | --- | --- |
| `postgres-password` | 必改 | 独立的随机数据库密码 |
| `admin-password` | 必改 | 首次创建管理员时使用，首次登录后必须修改 |
| `sandbox-api-key` | 必改 | 自行生成独立随机密钥，调用端和控制面通过同一 anchor 共用。已有安装保留原密钥，原先留空的安装必须补填 |
| `public-app-url` | 远程访问必改 | 浏览器实际使用的完整网站地址，例如 `http://203.0.113.10:8080` 或 `https://nexaflow.example.com`；不含 `/api`、查询参数或片段 |
| `web-port` | 按需 | 默认 `"8080:3000"`，左侧是宿主访问端口，右侧 `3000` 是容器端口；改成 `"80:3000"` 时，HTTP 网站地址通常无需再带端口 |
| `environment` | 按访问方式 | HTTP 使用 `development`；完成 HTTPS 反向代理配置后使用 `production` |

数据库密码、管理员密码和沙箱密钥应分别使用独立随机值。每项运行一次以下命令，将输出保存在私有部署文件中。

```bash
openssl rand -hex 32
```

使用服务器 IP 直接访问时，将三个 `REPLACE_WITH_…` 替换为生成的值，将示例 IP 换成实际服务器地址。保留其他配置项。

```yaml
x-settings:
  postgres-password: &postgres-password "REPLACE_WITH_POSTGRES_PASSWORD"
  admin-password: &admin-password "REPLACE_WITH_ADMIN_PASSWORD"
  sandbox-api-key: &sandbox-api-key "REPLACE_WITH_SANDBOX_API_KEY"
  public-app-url: &public-app-url http://203.0.113.10:8080
  web-port: &web-port "8080:3000"
  environment: &environment development
```

> `docker compose pull` 拉取版本标签当前指向的镜像。若仓库重用了标签，拉到的内容可能改变。升级时请使用新版本的完整配置，以便同时更新网络设置、内置 OpenSandbox 配置和镜像。

只改值，保留 `&postgres-password` 等 anchor 和服务中的 `*postgres-password` 引用。实际部署文件须私密保存，避免提交真实凭据。上面的十六进制随机值不包含 `$`；自行设置的密码若包含字面 `$`，在 Compose 中必须写成 `$$`。新应用在 `development` 与 `production` 下都会拒绝 `CHANGE_ME_*`、`REPLACE_WITH_*` 及旧模板值 `NexaFlow@123..`。

管理员用户名、邮箱和显示名称在 `x-backend-environment` 中按需修改：

```yaml
  BOOTSTRAP_ADMIN_USERNAME: admin
  BOOTSTRAP_ADMIN_EMAIL: admin@example.com
  BOOTSTRAP_ADMIN_NAME: 系统管理员
```

`admin-password` 只用于空库首次引导。后续重启不会重置账号密码或再次授予管理员权限，已有账号请在系统中修改密码。修改 `postgres-password` 也不会轮换已有数据库的密码。

#### 2. 校验、拉取和启动

Linux 主机首次安装时，先按[数据目录说明](#4-日志升级与数据保留)预建上传目录。填写密钥后在 `docker-compose.yml` 所在目录运行以下命令。

```bash
docker compose config --quiet
docker compose pull
docker compose up -d --wait
docker compose ps -a
```

`config --quiet` 校验配置，不启动服务。定制应用、PostgreSQL 和执行镜像已公开发布，使用明确的版本标签，同时提供 AMD64/ARM64，默认地址可直接匿名拉取；Redis、Qdrant 和 OpenSandbox 辅助组件使用公开镜像。日常安装沿用 `x-images` 中的镜像和 `db`、`redis`、`qdrant`、`opensandbox` 等容器内部地址。

OpenSandbox 配置通过 Compose `configs.content` 内置。单机部署启动 **8 个常驻容器**，包括 `opensandbox`、`api`、`frontend`、`worker`、`agent-worker`、`db`、`redis`、`qdrant`。另有 3 个 `*-image` 镜像预拉取容器和 1 个 `migrate` 迁移容器，正常完成后均显示 `Exited (0)`。前端仅接收自身的运行时环境变量。

`config --quiet` 可校验未填写密钥的模板。启动时，控制面等待 3 个镜像预拉取容器成功退出，再使用配置的密钥探测本地 `GET /v1/sandboxes`。留空、使用占位符或控制面鉴权失败都会阻止迁移、API 和两个 Worker 启动，前端等待 API 就绪。如遇启动失败，检查 `docker compose ps -a`、`docker compose logs opensandbox` 和 `x-settings.sandbox-api-key`，避免分享含密钥的完整配置。执行服务不可用时，任务不会回退到业务宿主机。

控制面走容器内网 `http://opensandbox:8088`；只有控制面拥有 Docker socket。执行容器及网络侧车按任务创建。`api` 与 `frontend` 直接作为 Compose 网络中的独立服务名解析，兼容 Next.js 代理转发及 Nginx 示例。

使用配置的网站地址访问，健康检查路径为 `/health`，API 文档为 `/docs`。默认管理员用户名是 `admin`，密码为设置的 `admin-password`。模型凭据、SMTP、企业身份和工作空间产品设置登录后管理，不写到部署文件。

#### 3. HTTPS、网络与执行隔离

**生产环境需要单独固定执行镜像。** `x-images` 中的版本标签用于 Compose 拉取。后端在 `production` 下还会校验 `OPENSANDBOX_IMAGE`，仅传标签会阻止启动。使用 `v0.1.0-beta.1` 原始发行附件时已包含此设置。

使用只含版本标签的模板时，在私有部署副本的 `x-backend-environment` 中将 `OPENSANDBOX_IMAGE: *sandbox-image` 改为下面这一行。将同版本 `nexaflow-sandbox` 经核实的完整引用（仓库地址加 `@sha256:` 和多架构清单摘要）保存在部署环境变量 `NEXAFLOW_EXECUTION_REF` 中，每次运行 Compose 时提供。升级时同步更新该变量。

```yaml
  OPENSANDBOX_IMAGE: ${NEXAFLOW_EXECUTION_REF:?Set the verified execution image reference}
```

HTTP 网站使用 `environment: development`，前端仍运行已经构建的镜像。配置好 HTTPS 反向代理后，在同一份 Compose 中同时修改：

```yaml
  public-app-url: &public-app-url https://nexaflow.example.com
  environment: &environment production
```

再运行 `docker compose up -d --wait`，启用 Secure Cookie 和 HTTPS 地址校验。仅修改 `environment` 不会自动配置证书或 HTTPS 入口。如果反向代理运行在宿主机，可将 `web-port` 设为 `"127.0.0.1:8080:3000"`，由反向代理转发到 `http://127.0.0.1:8080`；容器内反向代理需使用它实际可达的地址。

**反向代理、`X-Forwarded-For` 与来源限流边界**：

- `frontend` 在专用 `frontend-api` 网络中通过 `http://api:8000` 转发 `/api/*`、`/v1/*` 与 `/health`。`api` 的 `FORWARDED_ALLOW_IPS` 只信任 `frontend-proxy-ip`。前端启动时加载 `forwarded-peer.cjs`，按 TCP 对端或明确配置的代理重写 `X-Forwarded-For`，并清除 `X-Real-IP` 与 `Forwarded`。API 先于前端启动，两个服务在此网络上使用不同的固定地址。如子网冲突，请在 `x-settings` 同时调整 `frontend-proxy-subnet`、`frontend-proxy-ip` 和 `api-ip`，避开网关和其他容器地址。
- 若前置了外部反向代理（如 Nginx、Caddy、ALB），反向代理必须覆写 `X-Forwarded-For` 为一个真实客户端地址，例如 `proxy_set_header X-Forwarded-For $remote_addr;`。在 `frontend` 环境将 `NEXAFLOW_TRUSTED_PROXY_IP` 设为该反向代理连接 `frontend` 时呈现的单个精确源 IP。
- **严禁**将 `NEXAFLOW_TRUSTED_PROXY_IP` 或 `FORWARDED_ALLOW_IPS` 设为所有来源（`*`）、宽泛私网网段或多人共享的 NAT/网关出口地址，否则攻击者可伪造来源绕过限流，或导致所有用户共享同一限流桶而互相阻断。
- 自建代理需要将整个 `/v1/` 路径转发到 API，并为事件流关闭响应缓冲。同时转发 Responses、Chat 的查询与取消路径、模型发现和清空记忆接口。保留 `X-NexaFlow-User` 请求头。内联附件解码后上限为 20 MiB，代理需容纳 Base64 和 JSON 开销。
- 容器化 Nginx 使用 `deploy/nginx/default.conf` 直连 `api` 和 `frontend` 时，接入 `frontend-api` 网络，并将 Nginx 的精确源 IP 加入 `api` 的 `FORWARDED_ALLOW_IPS`。保留示例中的访问日志脱敏与错误日志配置，避免下载、邀请或 OAuth 令牌落入代理日志。

云安全组/外部防火墙仅开放网站和必要运维端口。控制面不发布 `8088`，但上游 OpenSandbox 动态映射宿主 `40000–60000` 沙箱端口，须阻止公网访问该范围。普通 Docker 共享宿主内核。需要 VM 隔离时，可在当前任务结束后将执行平面迁到[独立 Kata 主机](../deploy/opensandbox/README.md)。改用受信任的外部 HTTPS `OPENSANDBOX_URL` 和对应 API Key，设置 `OPENSANDBOX_ALLOW_INSECURE_HTTP=0`。单机模板始终启动本地控制面，仅修改 URL 仍会保留本地控制面及 Docker socket。独立主机部署需在私有编排中将本地控制面、镜像预拉取和相关就绪依赖一起迁到执行主机，确保外部控制面通过鉴权检查后再启动业务服务。

#### 4. 日志、升级与数据保留

```bash
docker compose logs -f api frontend worker agent-worker
docker compose down
```

`down` 停止并移除容器及网络，数据仍保存在 Compose 所在目录的 `deploy/data`。不要在服务运行时删除或移动数据库、Redis、Qdrant 及上传目录。

1. 暂停新任务，等待在途任务结束，核对待审批和待输入的对话。[新版等待规则](RUN_RELIABILITY.md)会结束已等待 30 分钟或工具执行结果不确定的旧 Agent 对话。
2. 停止写入，备份私有 Compose、PostgreSQL、Redis、上传文件和 Qdrant 数据。使用外部对象存储时也需保留对应版本。恢复演练请使用独立目录、网络和端口。
3. 将原密码、网站地址和网络设置迁入校验过的新版发行附件。保留新增配置项和原始数据挂载路径，在原安装目录运行 `docker compose config --quiet`、`docker compose pull`、`docker compose up -d --wait`。
4. 检查服务健康、登录、历史对话、知识文档及下载。需要回退时先停写，保留升级后的数据，再用原配置和同一备份时点的数据恢复。切回旧镜像无法撤销数据迁移或对话状态变更。

使用已有数据库或旧开发数据目录时，首次运行 `make dev` 前也要备份。PostgreSQL 保持 17，切换镜像后迁移 `202612230002` 会把已安装的 `vector` 0.8.6 升至 1.0.0、`pg_search` 0.25.2 升至 0.28.3。新库直接创建新版本。外部 PostgreSQL 需先安装相应扩展包并预加载 `pg_search`，由扩展所有者完成更新或执行迁移。其他扩展版本由运维人员管理。可执行 `SELECT extname, extversion FROM pg_extension WHERE extname IN ('vector', 'pg_search');` 核对结果，并用原有文档验证中文检索。Alembic 降级不会还原扩展，回退时需配套恢复备份和旧镜像。

从 Qdrant 1.19 升级生产数据时，先在备份副本上按 1.19 → 1.20 → 1.21 逐个次版本验证集合、点数和检索结果。Redis 7 升至 8 后先确认持久化数据能够加载和任务可以消费，再恢复写入。回退时使用升级前的快照。

升级到以 UID/GID `10001:10001` 运行的应用镜像时，先确保 `deploy/data/uploads` 及现有文件可由该身份读写。新安装可用 `sudo install -d -m 0750 -o 10001 -g 10001 deploy/data/uploads` 预建目录。已有文件若由旧版容器的 root 用户持有，备份后仅对上传目录执行 `sudo chown -R 10001:10001 deploy/data/uploads`。

使用示例 Nginx 配置时，保留全局错误日志以诊断启动与配置错误。代理请求用访问日志中的上游地址、状态、连接耗时、响应头耗时和响应耗时定位，日志格式省略含令牌的 URI、查询串和 Referer。

#### PostgreSQL 结构升级与回退（202612250001 至 202612250006）

升级前先在备份副本上走完整迁移并记录耗时、磁盘和 WAL 增长。正式升级安排停写窗口，排空 API 和 Worker 连接。时间字段校验会扫描多张表，事件主键扩容会重写表并重建索引。迁移中的 5 秒锁等待上限不限制扫描和重写耗时，并发索引操作也可能等待旧事务。

| 迁移 | 检查与处理 |
| --- | --- |
| `202612250001` | 旧库的个人画像若仍按 Agent 拆分，先按 `workspace_id, user_id` 分组检查多份画像。无冲突时保留画像 ID、开关、任务代次和全部关联记录，只移除画像表的 Agent 绑定。若有冲突，迁移停止。需核实用户选择、同名记忆与兴趣、未完成任务及其代次，处理完再重试。不要直接删除画像，关联记录会级联删除。 |
| `202612250002` | 检查迁移中列出的历史时间是否为空、当前发布版本是否属于同一工作空间和应用、再生引用是否同属一个工作空间。遇到不合规记录会回滚本批。根据原始记录核实后修复，避免用迁移时间代替历史时间。 |
| `202612250003` | 仅清理有等价有效唯一键的普通索引。新库复用现有邀请令牌唯一索引作为约束，旧库保留已有唯一约束。并发索引 DDL 单独提交，中断后先检查索引有效性，再重跑升级。 |
| `202612250004` | 将事件 ID 和所属序列一起扩为 bigint，保留旧 ID。核对序列上限、事件续传和追加输入。已有 ID 或下一次发号超出 int4 范围时会拒绝降级，禁止手工回拨序列。 |
| `202612250005` | 为记忆画像增加应用密钥和外部用户摘要，约束站内用户与外部用户两种归属互斥，已有站内画像保留。仍有外部画像时拒绝降级。请在开始回退前核对数据保留要求并备份，若需保留画像应恢复配套备份。 |
| `202612250006` | 并发建立应用密钥和外部用户摘要唯一索引，升级完成前不要放开写入。降级会在移除索引前检查外部画像，存在记录时停止并保留唯一性约束。 |

在 `backend/` 对已升级的副本执行 `uv run python -m alembic check`，再用下方空间诊断检查索引状态，并回归个人记忆、发布、邀请、历史对话和知识库中文检索。降级目标是上一版正式迁移链的结构，不会恢复旧库特有的 Agent 画像绑定。若需还原原始结构或已超出 int4 范围，应恢复升级前的配套备份。

#### 账号凭据退役、24 小时临时密码与本地运维恢复

- **受管新账号**：管理员创建的账号使用固定初始密码，24 小时内有效，首次登录必须修改。请在受控网络内完成首次登录，避免未激活的账号暴露在公网。
- **升级退役（迁移 `202611240001`）**：对已有非空库执行迁移时，会写入 `bootstrap_state` 围栏（永久阻止重启按用户名重新提权），同时仅使尚未完成首次改密（`must_change_password=true`）的旧受管账号（`user.create`）及仍使用已知模板口令（`NexaFlow@123..`、`CHANGE_ME_Admin_123!`）的未激活引导账号密码失效，并撤销这些待激活账号的刷新会话。已完成首次改密的活跃账号、操作者自定义的引导密码以及所有用户的管理员角色均保持不变。
- **无 SMTP 锁定唯一管理员时的本地可审计恢复**：若升级前仅存在一个仍使用已知默认模板口令且未改密的引导管理员、且尚未配置 SMTP 邮件找回，该账号在迁移后将无法用旧口令登录。此时禁止通过环境变量自动恢复或提升角色；运维人员须在具备数据库访问权限的宿主/容器上使用 `scripts/recover_user_password.py`（默认只读，仅按不可变 `user_id` 操作，不修改 `is_global_admin` 或停用状态，并写入 `audit_logs` 与 `system_logs`）：

```sh
# 1. 只读查询管理员列表，获取目标账号的不可变 user_id
docker compose run --rm --no-deps api python -m scripts.recover_user_password --list-admins

# 2. 只读核对目标账号信息
docker compose run --rm --no-deps api python -m scripts.recover_user_password --user-id <USER_ID>

# 3. 签发一次性 24 小时临时密码（同步撤销全部刷新会话与旧找回令牌，并写入审计与系统日志）
docker compose run --rm --no-deps api python -m scripts.recover_user_password \
  --user-id <USER_ID> --apply --reason "upgrade bootstrap admin recovery"
```

源码环境可在 `backend/` 下使用 `uv run python -m scripts.recover_user_password ...`。拿到一次性临时密码后请在 24 小时内登录并立即完成改密。

#### 工作流模板预算与平台差异

- 工作流自定义回复节点与表单节点模板在语法检查阶段仅解析 AST 并做符号分析，不进行常量求值；实际编译与渲染通过 Jinja 沙箱在独立、受资源限制的子进程中执行（不提供 OpenSandbox/namespace 级系统隔离），受并发信号量（2）、上下文 JSON 上限（2 MiB）、输出上限（1 MiB）、CPU 时间（2 秒）、墙钟超时（3 秒）及内存上限（128 MiB）约束，且通过线程池卸载以防阻塞 Agent Worker 事件循环。
- **Linux（生产容器）**：子进程强制启用 `RLIMIT_AS`（128 MiB）、`RLIMIT_CPU`（2 秒）、`RLIMIT_CORE`（0）与墙钟超时（3 秒），支持完整沙箱 Jinja 语法并受硬预算保护。
- **macOS / Darwin（本地开发）**：操作系统不强制进程级 `RLIMIT_AS`，因此解析阶段刻意将可用语法限制为非放大可移植子集（变量/属性/下标引用、`if`、基于引用的简单 `for`，以及无参 `upper`/`lower`/`trim`/`length`/`first`/`last` 过滤器），依赖内存硬限的高级语法（如 `set`、算术放大、带参过滤器、递归循环）会在本地校验时直接拒绝。
- **Windows**：子进程通过 `pywin32` Job Object 强制设置 `JOB_OBJECT_LIMIT_PROCESS_MEMORY`（128 MiB），缺少 `pywin32` 或无法应用限制时默认失败关闭（fail-closed）。

从先前合并 `app` 容器的旧拓扑升级时，先用旧配置执行 `docker compose down` 再替换文件；若已换成新配置，先执行 `docker compose down --remove-orphans`。之后再拉取并启动，避免旧 `app` 与新拆分容器同时运行。`worker` 中包含唯一的 Beat，保持单实例运行，不能通过 `--scale worker=N` 扩容。

需要增加 Agent/Workflow 并发时，可直接对无状态的 `agent-worker` 横向扩容，不会启动第二个 Beat，也不开放端口：

```sh
docker compose up -d --wait --scale agent-worker=2
```

这里的 `2` 是 `agent-worker` 容器总实例数；`worker` 仍保持唯一后台队列与 Beat 实例。
默认每个 Agent Worker 并发 12 个 Run，共享 4 个常驻和最多 8 个临时 PostgreSQL 连接。调低数据库池配置时，默认并发一并减少。手动调高并发仍受连接池上限约束，扩容时要为 API、后台 Worker 与数据库维护留出连接。
Worker 数量不增加沙箱容量，必须共享同一数据库、Redis、对象存储和执行主机目录。
本机 local 存储可共享现有上传卷；跨机器 Worker 应先完成下述存储迁移。
各服务复用 `x-images.app`，升级时选择包含新代码的应用版本。

两个 Worker 各自使用本容器的 Celery 节点名检查 broker 往返。更新应用、数据库或执行镜像时，在 `x-images` 记录版本标签，并用 `python -m unittest scripts.compose_test scripts.release_test` 校验引用、发行打包与拓扑。

已有大表加减索引时，用独立 Alembic revision。在 PostgreSQL 分支内通过 `op.get_context().autocommit_block()` 执行带 `postgresql_concurrently=True` 的 `op.create_index` 和对应的 `op.drop_index`。兼容测试数据库的分支用普通索引操作。上线验证检查 `pg_index.indisvalid`，失败留下无效索引时先查明失败原因，再通过 `DROP INDEX CONCURRENTLY` 清理后重试。

### PostgreSQL 空间与统计维护

#### 只读诊断

先通过本机 PostgreSQL 连接配置选定目标库，再在源码根目录用新的 `psql` 会话运行[空间诊断 SQL](../backend/app/infra/db/sql/maintenance/postgres_storage.sql)。脚本使用 PostgreSQL 17 的系统目录、统计视图和文件大小函数，不读业务行，不依赖额外扩展，也不执行维护。

```sh
psql -X -v ON_ERROR_STOP=1 -f backend/app/infra/db/sql/maintenance/postgres_storage.sql
```

1. 核对库名、采样时间、数据库统计重置时间、`track_counts` 和 `autovacuum`。重置后或刚批量写入时，统计可能尚未更新。
2. `public` 普通表按总字节数排序。主表（含辅助文件）、TOAST（含自身索引）、主表索引三项相加即总量。`planner_rows` 取自 `pg_class.reltuples`，-1 表示尚无估算。`n_live_tup` 和 `n_dead_tup` 也是估算。两处数字不一致或活行估算为零时，结合最近分析时间和 `n_mod_since_analyze` 判断统计是否过旧，不能据此认定空表或计算可释放空间。
3. 逐项核对索引大小、访问方法和有效状态。知识分段表的 `ix_knowledge_document_chunks_bm25_search` 已计入 `index_bytes`。即使 `idx_scan` 为零，也应核对统计窗口、约束和实际查询计划再决定是否保留。

#### 按需维护

保留 autovacuum 和自动分析。批量删除后若死元组持续累积，先检查表级自动维护设置、长事务和复制槽是否推迟回收。下表以 `audit_logs` 为例。确认目标表和维护窗口后，另开会话按需执行，`VACUUM` 不能放进事务块。

| 现象 | 操作 |
| --- | --- |
| 数据分布已改变，估算过旧 | `ANALYZE public.audit_logs;` 更新规划器统计，不回收空间 |
| 大量删除已提交，自动清理跟不上 | `VACUUM (ANALYZE, TRUNCATE FALSE) public.audit_logs;` 回收供后续写入复用的空间，跳过表尾截断以避免该步骤的独占锁 |

在新会话复查维护时间、行数估算、后续写入的空间增长和查询耗时。普通 `VACUUM` 后文件大小可能不变。若需量化表内空闲和死元组占比，数据库管理员可在已安装 `pgstattuple` 的环境中于低峰时段用 `pgstattuple_approx` 初查，必要时用 `pgstattuple` 全表扫描。B-tree 可另用 `pgstatindex` 检查，BM25 应按部署的 `pg_search` 版本单独评估并回归中文检索。

表内空闲空间可复用，不能直接折算成可归还操作系统的字节数。只有确认需要归还磁盘空间，完成备份并评估额外容量和停机影响后，才考虑会重写表并持有独占锁的 `VACUUM FULL`。

### 镜像命名与发布

发行镜像统一位于 `registry.cn-shanghai.aliyuncs.com/ai-studios`，三者使用同一个 `v<major>.<minor>.<patch>` 版本号（可带 `-alpha.N` / `-beta.N` / `-rc.N`）：

| 镜像 | Compose 引用 | 内容 |
| --- | --- | --- |
| `nexaflow-app` | `x-images.app` | API、前端、两类 Worker 与迁移共用的业务镜像 |
| `nexaflow-postgres` | `x-images.postgres` | PostgreSQL 17、`pg_search` 与 `pgvector` |
| `nexaflow-sandbox` | `x-images.sandbox` | OpenSandbox 按需启动的执行环境 |

Compose 只写版本标签，例如 `nexaflow-app:vX.Y.Z`。OpenSandbox 官方组件、Redis 与 Qdrant 使用上游版本标签。发布脚本在打包时校验三个 NexaFlow 镜像的多架构清单摘要。

仓库根目录的 `docker-compose.yml` 跟随最新发行版，包括预发布版。维护者每次发布时通过 PR 将校验过的发行附件同步到仓库根目录。`SHA256SUMS` 只校验同次发布的原始附件。`v0.1.0-beta.1` 的原附件仍含摘要，与改用版本标签的根文件不同。只有三个镜像均已发布并通过匿名拉取检查后，才能更新根文件。

发布维护者完成以下一次性准备：在 ACR 确认上述三个仓库为公开仓库，并在 GitHub 仓库 Secrets 中配置 `ALIYUN_REGISTRY_USERNAME` 与 `ALIYUN_REGISTRY_PASSWORD`。凭据只供 CI 登录使用，不进入 Compose、镜像构建参数或发行附件。

完成代码审查、合入 `main` 并等待该提交 CI 全部通过后，在 GitHub Actions 手动运行 **Release**，选择 `main` 并填写一个未使用的新版本号。该操作会向镜像仓库和 GitHub 写入发布内容，应在取得发布授权后执行。流程依次：

1. 校验版本号、部署测试及该提交的 CI 状态，拒绝已存在的标签或 Release。
2. 从同一个提交构建并推送三种 `linux/amd64` / `linux/arm64` 镜像，记录源码提交和发行版本；沿用 ACR 个人版兼容参数 `provenance=false`、`sbom=false`。
3. 退出镜像仓库登录，再检查三个版本标签可匿名读取、与构建返回的摘要一致且包含两个 Linux 架构。
4. 从根 Compose 模板生成配套 `docker-compose.yml` 与 `SHA256SUMS`，校验含 OpenSandbox 的部署配置和附件校验和，再为同一源码提交创建 GitHub Release；带预发布后缀的版本标为 prerelease。

发布过程中任一镜像或检查失败，不创建 Release。已上传的镜像可能保留，可修复后重跑同一提交；已发布的版本必须使用新版本号，不能覆盖。生成的发行附件是唯一模板的版本化产物，不另设环境专用 Compose，也不要求安装者运行发布脚本。

维护者已完成三种镜像发布时，也可在安装 Python 3.11+ 与 Docker Buildx 的机器上，从源码根目录打包（参数中的摘要必须来自该版本的真实多架构 manifest）：

```bash
python3 -m scripts.release --version "$RELEASE_VERSION" \
  --app-digest "$APP_DIGEST" --postgres-digest "$POSTGRES_DIGEST" \
  --sandbox-digest "$SANDBOX_DIGEST" --output-dir /tmp/nexaflow-release
```

脚本会联网只读检查版本标签与摘要，不推送镜像、不创建 Release、不覆盖已有附件。发行附件中的校验和针对未编辑的 Compose，填写部署密码前完成核对。升级仍保留原数据目录、密码和网站配置；执行镜像完整引用属于 Run 冻结配置，改名或补标签前先等待在途 Run 结束，再更新服务。

### 私有对象存储与迁移

默认 `OBJECT_STORAGE_BACKEND=local` 保留单机持久卷。多业务节点可选择共享文件系统，
或在共享 `x-backend-environment` 配置 `OBJECT_STORAGE_BACKEND=s3`、
`OBJECT_STORAGE_BUCKET`、`OBJECT_STORAGE_REGION`、`OBJECT_STORAGE_ACCESS_KEY`、
`OBJECT_STORAGE_SECRET_KEY`；S3 兼容服务另配 `OBJECT_STORAGE_ENDPOINT`。
生产自定义 endpoint 要求 HTTPS。凭据只下发后端，桶保持私有；至少授权对应桶的
Get/Head/Put/List/Delete，不设置 public ACL。API 与所有 Worker 必须使用相同配置。

知识文档、canonical Markdown、附件资产和一次性上传通过同一存储接口访问。
下载保持原有 HTTP 授权，解析器在线程内临时下载到本地，结束后清理；
会话产物和持久工作文件版本继续由 PostgreSQL 保存。
对象存储不提供跨 PostgreSQL 的原子事务，已有持久清理意图和 Beat 恢复机制仍须保留。
远端对象需纳入独立备份及生命周期策略，不能把可被引用的知识文件统一设成 24 小时过期。

切换前暂停新上传及执行，等待在途任务结束并备份 PostgreSQL、上传目录。
在有私密目标存储配置的源码环境，从 `backend/` 执行
（默认只读；不打印对象名和凭据）：

```sh
uv run python -m scripts.migrate_object_storage --source-root /absolute/path/to/uploads
uv run python -m scripts.migrate_object_storage --source-root /absolute/path/to/uploads --copy
uv run python -m scripts.migrate_object_storage --source-root /absolute/path/to/uploads
```

部署容器内使用同一应用镜像自带的 Python 和脚本，例如：

```sh
docker compose run --rm --no-deps api python -m scripts.migrate_object_storage --source-root /data/knowledge
```

复制阶段给该命令追加 `--copy`。对账脚本同样可用
`docker compose run --rm --no-deps api python -m scripts.reconcile_model_usage ...`。

首轮缺少对象返回 2。`--copy` 只复制缺少的 key，逐文件验证 SHA-256；
已有对象内容不一致时停止，不覆盖或删除源文件。最后一轮必须 `missing=0`。
再统一切换 API/Worker 配置，检查旧文档下载、Markdown/资产、上传解析与删除清理后恢复流量。
尚未恢复写入时可切回保留的 local 卷；切换后有新文件写入时，先停写并把增量同步回来，
不能直接退回旧目录。不要让 local 和 S3 Worker 混跑。

### 资源容量

以下建议按模型、Embedding 和 reranker 使用外部 API、知识库数据较少、普通 Docker 单机部署估算，不含本地模型推理资源，也不是已完成满载压测的硬件下限：

| 使用范围 | CPU / 内存 | 配置和限制 |
| --- | --- | --- |
| 单人轻量体验 | 2 vCPU / 4 GB | `OPENSANDBOX_MAX_SANDBOXES=1`，避免批量文档解析和并行执行 |
| 小规模完整使用，推荐起步 | 4 vCPU / 8 GB | 沙箱上限设为 `2`，保留业务与宿主机余量 |
| 默认 4 台沙箱，可能同时执行重任务 | 8 vCPU / 16 GB | 保留沙箱上限 `4`；大量解析、索引和模型并发需继续按负载扩容 |

容量值在 Compose 的 `x-backend-environment.OPENSANDBOX_MAX_SANDBOXES` 中修改。默认预热池关闭，空闲时不保留执行沙箱。后台 Worker 仍按任务自动伸缩；低配环境避免同时导入大量文档，仅启动成功不能证明峰值内存足够。

执行档位由 `backend/app/adapters/execution/resources.py` 定义：small 为 1 vCPU / 512 MiB，standard 为 1 vCPU / 1 GiB，heavy 为 2 vCPU / 2 GiB。普通 bash/脚本 Skill 为 standard，文件渲染、固定文档 Skill 和依赖安装能力为 heavy；Run 按冻结能力集取足够的档位，这是每台沙箱的限额，不代表始终占满。4 台 heavy 接近上限时，仅执行沙箱就可能使用约 8 GiB，此外还有业务进程、数据库、向量索引、网络侧车和宿主机。

每个 Run 最多按需使用一台共享代码/技能/渲染沙箱；已退役的本地 stdio MCP 不再创建独立宿主或预留第二个槽位。大知识库会增加 PostgreSQL/Qdrant 的存储、索引和查询需求，向量容量需按数据量另算，参见 [Qdrant 官方容量说明](https://qdrant.tech/documentation/capacity-planning/)。拆分容器简化的是部署排障与独立启停，不会减少业务进程的 CPU/内存开销。

### 环境变量与产品配置

部署的进程环境直接来自 Compose 的共享 `x-backend-environment` 和各服务的 `environment`。根 `.env.example` / `.env` 只用于宿主机开发；开发监督器会覆盖数据库容器的本地凭据与回环端口，不修改部署文件，也不将部署密码带入开发服务。首次运行 `make dev`（或 `.env` 中 `BOOTSTRAP_ADMIN_PASSWORD` 为空或为旧模板值 `NexaFlow@123..`）时，`scripts/dev.py` 会生成独立随机密码并写入权限 `0600` 的私有根 `.env`；可在根 `.env` 的 `BOOTSTRAP_ADMIN_PASSWORD` 行查看该初始密码。修改 `.env` 不会重置已有数据库中的用户密码。

`JWT_SECRET_KEY` 与 `MODEL_SECRET_KEY` 是唯一由应用创建并持久化的密钥：API 与
Worker 启动时先查 `platform_secrets`，缺失才创建（用环境变量中的值作为初始值，
否则随机生成），已存在时永远使用库中的值；`.env.example` 因此不再列出这两个变量。
各 Celery 执行进程从同一张表读取密钥并保存在内存，启动脚本会从子进程环境移除这两个键。
密钥不可变，环境变量只对空库生效，所以重写或改错 `.env` 不会让会话失效或让已保存
的密文无法解密。

[跨部署导入与导出应用草稿](APPLICATION_TRANSFER.md)使用可移植的 `.nf` v2 文件。各环境可以保留自己的部署密钥。旧版加密文件仍需源环境数据库中的旧文件密钥，升级后请在源环境重新导出。

Prometheus 可从 API 的私有地址抓取 `/metrics`。在 API 环境设置 `NEXAFLOW_METRICS_TOKEN`，为抓取任务配置相同的 Bearer 凭据。指标按 HTTP 方法、路由模板和状态聚合。配置 `OTEL_EXPORTER_OTLP_ENDPOINT` 或 `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` 后，API 和 Celery 通过 OTLP HTTP 上报请求、任务、Agent / Workflow Run、模型请求尝试和统一工具执行 trace，包含模型耗时、首 chunk 延迟与已报告 Token，具体字段和敏感数据边界见[运行可靠性](RUN_RELIABILITY.md#模型请求重试与追踪)。API `/metrics` 不汇总其他 Worker 进程中的数据。用 `OTEL_SERVICE_NAME` 区分 API 和 Worker，采集器和保留策略由部署环境管理。

`.env.example` 只列常用的本地开发边界。高级进程变量可按需写入 Compose 的
共享后端 `environment`；不必把稳定的代码默认值全部抄入部署文件：

- 拓扑与运维：`POSTGRES_DB`、`POSTGRES_USER`、`POSTGRES_HOST`、`POSTGRES_PORT`、
  `DATABASE_URL`、`ENVIRONMENT`、`LOG_LEVEL`、`KNOWLEDGE_STORAGE_DIR`、
  `CELERY_BROKER_URL`、`PUBLIC_APP_URL`、
  `MCP_ALLOW_PRIVATE_NETWORKS`、`CORS_ORIGINS`。部署镜像和网站端口直接编辑 `x-images` / `x-settings.web-port`；`NEXAFLOW_APP_IMAGE` 和 `NEXAFLOW_PORT` 不再控制部署 Compose。`NEXAFLOW_POSTGRES_IMAGE` 仅用于本地开发的数据库镜像覆盖。
- 执行容量：共享后端配置的 `OPENSANDBOX_MAX_SANDBOXES` 限制所有 Worker 同时存活的沙箱总数，当前单机 Compose 设置为 `4`。代码默认 `0` 表示不限制，但 `production` 要求正数。按执行主机的承载能力设置；槽位记录在 Redis（`CELERY_BROKER_URL`）中，按沙箱的原生过期时间自动失效。满载时立即交回 Worker，ToolInvocation 保存最多 300 秒且不超过 Run deadline 的资源等待，确认未派发的等待不消耗执行尝试。新 Run 在第一次真正需要沙箱时预留单个容器槽位，按需创建；纯模型对话与远程 HTTP/SSE MCP 调用不占用沙箱。准入按工作空间轮转、空间内到达顺序执行，仍由 heartbeat/Beat 重试唤起。Redis 不可用时不创建沙箱。高级可选 `OPENSANDBOX_MEMORY_BUDGET_MIB` / `OPENSANDBOX_CPU_BUDGET` 默认 `0`（不启用加权预算），设置后扣除预热池的保守成本；数量、内存、CPU、workspace 和 consumer 额度必须同时满足。详见 [可靠性与准入契约](RUN_RELIABILITY.md)。
- 兼容既有部署的高级运行策略：`MCP_REQUEST_TIMEOUT_SECONDS`、
  `MODEL_REQUEST_TIMEOUT_SECONDS`、`AGENT_TOOL_TIMEOUT_SECONDS`、
  `AGENT_RUN_TIMEOUT_SECONDS`、`AGENT_MAX_TURNS`、`AGENT_MAX_TOOL_CALLS`、
  `AGENT_MAX_KNOWLEDGE_CALLS`、`AGENT_MAX_KNOWLEDGE_ROUNDS`、
  `AGENT_MAX_MODEL_TOKENS`、`AGENT_EXECUTOR_LEASE_SECONDS`、
  `AGENT_EXECUTOR_HEARTBEAT_SECONDS`、`AGENT_EVENT_POLL_SECONDS`、
  `WORKFLOW_SANDBOX_TIMEOUT_SECONDS`、
  `AGENT_EXTERNAL_AGENT_RUNS_PER_MINUTE`、
  `AGENT_EXTERNAL_CONSUMER_RUNS_PER_MINUTE`、`JWT_EXPIRES_MINUTES`、
  `REFRESH_TOKEN_EXPIRES_DAYS`。这些值的权威默认值在
  `backend/app/infra/config/settings.py`；保留环境覆盖是为了已有部署兼容和受控调优。

## 关键约定

- 根 `docker-compose.yml` 是唯一部署配置；镜像在 `x-images`，凭据和网站设置在 `x-settings`。本地开发仍单独读取私有根 `.env`，不会把它注入部署容器。
- `api`、`worker`、`agent-worker` 与 `frontend` 分别作为独立容器运行，共用业务镜像；`frontend` 不继承后端凭据环境变量，各业务容器均丢弃全部 capability，保留默认 AppArmor/seccomp 和 `no-new-privileges`，不挂 Docker socket。OpenSandbox 控制面默认与业务服务同机运行，也可改用外部服务；执行容器由控制面按需创建，不挂载业务数据。
- API 与 Worker 必须共享 `KNOWLEDGE_STORAGE_DIR` 并连接同一个 `QDRANT_URL`，否则 worker 会漏读上传文件或写入不同向量库。
- `backend/scripts/worker.py --role` 决定一个 Worker 的职责：`all`（默认，本地开发）消费全部队列并内嵌 Beat；`background` 只消费 `celery` 队列（知识库、工具测试、邮件、清理）并内嵌 Beat，用 prefork 自动伸缩；`agents` 只消费 `agents-legacy`/`agents-v2`，不带 Beat，用线程池让同一进程的所有对话共享一个事件循环，默认并发 32（可追加 `--concurrency=N`）。部署中的 `worker` 与 `agent-worker` 容器分别承担这两种角色，不将两种池混合；两者使用不同 Celery 节点名，避免控制消息冲突。Worker 使用 NullPool，每个执行中的 Run 会短暂占用 PostgreSQL 连接，调大并发前要确认 `max_connections` 足够。
- API 与内嵌 Beat 的后台 Worker 必须连接同一 PostgreSQL/Redis；后台 Worker 只运行一个实例，由 Beat 重新派发 queued/租约过期的 Knowledge Task 与 Agent Run。Agent Run 只在消息超过租约时长仍未被消费、或租约刚过期时才重新派发，并记录在 `agent_run_states.redispatched_at`，积压时不会每轮重复投递；发现 Run 已被其他 Worker 持有有效租约的重复消息直接结束，不再定时重试。Celery 的 late ack、worker-lost reject 与数据库租约共同完成接管。
- 单机 Compose 固定通过 `OPENSANDBOX_URL` 访问控制面，`OPENSANDBOX_API_KEY` 取自必填的 `sandbox-api-key`，生产后端的 `OPENSANDBOX_IMAGE` 仍须使用不可变摘要。[第三方集成 CLI](INTEGRATIONS.md) 需要新版执行镜像和共享私有存储，安装、登录和调用在独立临时沙箱按阶段使用固定域名。其他程序默认无外网。适配器在写入代码或凭据前核对实际 dns+nft 默认拒绝与私网 deny 规则，不接受 dns-only 降级。Agent/Workflow Run 冻结非敏感镜像和网络指纹，配置漂移时拒绝重试，保留原始工具、预算和截止时间。
- 联网命令受部署上限和系统「安全中心」域名规则共同限制。`OPENSANDBOX_COMMAND_NETWORK` 默认 `offline`，改为 `allowlist` 后仅接受 `OPENSANDBOX_COMMAND_DOMAINS` 中的精确域名，`public` 接受有效公网域名。默认每次询问。仅当控制台或公开页面的顶层对话使用完全访问模式、且管理员把本次所有域名都设为「始终允许」时，联网命令才免于确认。任一域名被拒绝都会阻止整次访问，包括依赖安装及专用集成。命令和 Skill 依赖安装仍需逐次批准，访问范围限于 `OPENSANDBOX_EGRESS_DOMAINS` 中已启用的包仓库。
- `execution_sessions` 持久化 Run 的沙箱 ID、短租约和依赖锁；任意 Worker 按 ID 接回，Skill 脚本、生成文件、历史渲染器和 bash 共用单个 Run 沙箱。结束/取消主动销毁，Beat 按分钟回收过期、孤儿和待关闭会话。
- 新建 Agent Run 默认自带 bash 能力，无需绑定，工具目录与选择器隐藏它；默认总预算为 36 轮、64 次工具调用、900 秒，单次请求按 24 轮安排，追加请求和最多 2 轮的失败修复共用剩余预算，历史 Run 保留原冻结预算。单条命令最多 300 秒，输出最多 30 KiB。新生成的执行主机配置 TTL 上限为 1860 秒；已有 `server.toml` 需由操作者提高上限，覆盖 Run 最长截止时间加 60 秒，配置生成器不会自动覆盖。
- `OPENSANDBOX_WARM_POOL_SIZE` 默认为 0，开启后从 `OPENSANDBOX_MAX_SANDBOXES` 扣除池大小；公开/API 每位访客在并发 Run 间最多同时占两台。small/standard/heavy 暂用 1 CPU/512 MiB、1 CPU/1 GiB、2 CPU/2 GiB；这些规格尚未做 Kata 生产校准。
- 旧 Unix Broker、Seatbelt/namespace supervisor、`SANDBOX_NETWORK`、宿主 Skills 目录和宿主依赖安装已移除。schema-v1 测试 Skills 需重新导入。
- Agent 执行器的代码默认心跳必须小于租约的一半；使用兼容环境覆盖时仍执行同一强校验。部署更新应先执行 Alembic，再滚动更新 API/Worker；回滚则先回滚进程，再降级 migration。
- 公开链接与 Agent API 的 Run 提交通过同一 Redis 做双桶限流；Redis 不可用时这些成本型入口返回 503，避免恢复后集中执行未受限请求。
- FastAPI `/docs` 和 `/openapi.json` 保留完整接口文档；Agent 概览中的专属文档页单独使用 Agent API Key 解锁，不替代或裁剪全局 Swagger。
- 宿主进程未覆盖 `QDRANT_URL` 时使用代码中的本地默认地址，Compose 则显式覆盖为服务地址；显式配置为空仍会在 `Settings.validate` 中失败。
