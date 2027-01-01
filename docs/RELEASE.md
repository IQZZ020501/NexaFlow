# NexaFlow 发布与回滚

正式发行需要已验收的候选版、同一组镜像摘要和发布负责人的确认。**发版与生产部署分开授权**。下面以 `v0.1.0-rc.1` 晋升到 `v0.1.0` 为例，版本号只作示范。安装步骤见[部署说明](DEPLOYMENT.md)。

## 何时运行

| 阶段 | 自动检查 | 通过条件 |
| --- | --- | --- |
| PR 和合并到 main | [CI](../.github/workflows/ci.yml) 检查后端、PostgreSQL、前端、Chromium、离线 Agent 回放与固定样稿 | 所有必需检查成功。登录、私有会话、文件预览、下载和历史版本等核心路径全部通过 |
| 夜间抽查 | 显式开启后重跑 CI，并在预发布站点执行合成任务、固定样稿渲染和模拟负载 | 值班人员跟进失败或趋势回退。定时执行不能签发候选版验收记录 |
| Alpha、Beta、RC | [Release](../.github/workflows/release.yml) 要求选中提交的最新 main push CI 成功，再运行[覆盖率检查](../.github/workflows/coverage.yml)，构建、安装、升级和恢复 | 后端至少 97%，前端至少 99%，沙箱测试成功。两种 Linux 架构安装与隔离检查均成功 |
| RC 验收 | [Quality qualification](../.github/workflows/quality.yml) 在专用主机核对 RC 后执行真实模型、文件、负载与连续观察 | 6 个必需任务、10 轮请求、4 个文件任务全部通过，渲染和负载达标，24 小时观察通过 |
| 正式发行 | 复用合格 RC 的三个多架构清单，重新核对标签、匿名读取、安装与附件 | 人工确认无未解决的 P0/P1、数据错误和越权问题。任何镜像摘要不一致都阻止创建 Release |
| 上线后 | [Production readiness](../.github/workflows/monitor.yml) 只读检查 API 与登录页 | 上线观察窗口内探测通过，值班人员确认关键业务、指标和告警正常 |

## 首次配置

新版本推送至 GitHub Container Registry（GHCR）。[发布脚本](../scripts/release.py) 将 GitHub Actions 提供的 `GITHUB_REPOSITORY_OWNER` 转为小写，生成 `ghcr.io/<owner>`。构建、升级演练、质量验收、正式版晋升和 Compose 渲染共用这个地址。本地默认使用 `ghcr.io/iqzz020501`，在其他账号或组织下手动打包时请设置对应的 `GITHUB_REPOSITORY_OWNER`。升级演练从上次发行的 Compose 读取旧镜像，首次迁移时仍需能从 ACR 拉取旧版应用和 PostgreSQL。

在 GitHub Actions 中选择 [GHCR login check](../.github/workflows/ghcr-login.yml)，从 `main` 手动运行。它在 `prerelease` 环境用仅有 `packages: read` 的临时 `GITHUB_TOKEN` 登录，结束时退出。登录检查不构建或推送镜像，也不创建 Release。只有 Release 的 `publish` 任务申请 `packages: write`。若同名包已存在，请在包的 **Package settings → Manage Actions access** 核对当前仓库的写权限。

1. 在 GitHub 为 `main` 配置保护和必需检查。创建 `prerelease`、`stable-release`、`staging-qa`、`production-monitor` 环境，限制为受保护的 main。为正式版设置必需审批人，禁止自批。工作流引用环境名不会自动配置审批规则。确认仓库所有者允许 GitHub Actions 创建和公开容器包。无需另存镜像仓库密码或个人令牌。
2. 预留 GitHub 托管的 `ubuntu-24.04` 和 `ubuntu-24.04-arm`。安装测试要把 Docker socket 交给 OpenSandbox，仅限一次性 Linux 主机。为预发布单独准备标签为 `self-hosted, linux, nexaflow-qa` 的可信专机，安装 Git、GitHub CLI、Docker、Compose 和 Buildx。该机能访问测试模型、镜像仓库和 QA 站点，不与生产、开发或不受信任的 PR 共用。保持主机连续在线至少 28 小时。
3. 使用候选版附件在这台专机部署独立 Compose 项目。为评测创建已改密的低权限测试账号、独立工作空间和固定模型的 Agent，启用沙箱及四种文档指南，禁用真实个人集成、外部写入和生产知识。确认选用新版本的指南，发布快照需要由所有者重新发布才会采用更新。保留模型版本、提示词、工具策略和供应商费用限额供复核。
4. 在 `staging-qa` 设置下表中的参数。仅经预算审批后打开仓库变量 `NEXAFLOW_NIGHTLY_QA=true`。所有开关默认关闭。定时 CI 和质量抽查分别计划在北京时间 01:37 和 02:17 启动，实际时间取决于 Actions 排队。夜间与手动验收串行使用专机，预约候选版窗口时暂停夜间付费抽查。

| 配置位置 | 名称 | 用途 |
| --- | --- | --- |
| 预发布环境变量 | `QA_SITE_URL`、`QA_COMPOSE_PROJECT` | 指向该测试项目的 HTTPS 站点根地址和实际 Compose 项目名。仅本机回环允许 HTTP |
| 预发布环境变量 | `QA_MAX_REPORTED_TOKENS`、`QA_NIGHTLY_VERSION` | 单次评测的正整数 Token 额度与夜间站点所部署的发行版本，后者需有 `release.json` |
| 预发布环境 Secrets | `QA_USERNAME`、`QA_PASSWORD`、`QA_WORKSPACE_ID`、`QA_AGENT_ID` | 专用测试账号和目标。每次新建登录会话，评测 CLI 仅接收本次访问令牌和目标，最后注销 |
| 生产监控环境变量 | `PRODUCTION_SITE_URL` | 不含账号、路径或查询参数的 HTTPS 站点根地址。仓库变量 `NEXAFLOW_MONITOR=true` 开启每 15 分钟只读探测 |

## 首次公开镜像

GHCR 新建的包默认私有，即使代码仓库已经公开。首次获准发布或切换仓库所有者后，等 `publish` 成功，再到所有者的 **Packages** 页面，逐一核对[三个包](DEPLOYMENT.md#镜像命名与发布)的来源和版本。公开前确认内容可对外分发并取得授权，然后在 **Package settings → Change visibility** 选择 **Public**。详见 [GitHub 包可见性说明](https://docs.github.com/en/packages/learn-github-packages/configuring-a-packages-access-control-and-visibility)。

`package` 在未登录 GHCR 的独立主机上校验三个摘要和两种架构。如果仅因包尚未公开而失败，设为公开后在原运行中选择 **Re-run failed jobs**，复用 `publish` 输出的源码和摘要。不要重跑全部任务。若 `publish` 本身失败或摘要不符，请按[异常处理](#异常处理和回滚)核实，禁止覆盖已有标签。

## 从候选版到正式版

1. **冻结版本。** 在 PR 中审查迁移影响、升级步骤、已知问题和恢复路径。合并到 main 后等 push CI 成功。带序号的 `alpha.N` 用于内部验证，`beta.N` 用于试用，`rc.N` 用于冻结后的验收。编号从 1 开始。
2. **构建一次。** 取得发版授权后，从 main 手动运行 Release，只填 `version=v0.1.0-rc.1`。流程拒绝已用的 Git 标签、Release、镜像标签及无法确认的仓库状态。三种镜像都包含 linux/amd64 和 linux/arm64。匿名检查通过后，流程将版本、源码提交、构建编号、三个清单摘要和 Compose 校验和写入 `release.json`。
3. **双架构演练。** 两台原生 Linux runner 下载同一份构建产物并检查 `SHA256SUMS`。每台用随机隔离配置验证八个常驻服务、迁移、首次改密、工作空间创建和真实 OpenSandbox 冒烟。预发布还用根 Compose 指向的上次发行镜像创建旧库，演练下一节的逻辑备份、升级与恢复。两台均成功后创建 GitHub Release。通过独立 PR 将原始 `docker-compose.yml` 同步回仓库，不提交带密码的副本。
4. **预发布验收。** 部署该 RC，核对 QA 地址确实路由到同一项目。使用 main 手动运行 Quality qualification，填 `candidate=v0.1.0-rc.1`。运行期间冻结站点与模型配置。检查报告、抽查实际 Office 文件并记录环境和已知限制。手动验收成功生成 `qualification`，有效保留期 14 天。原始构建清单保留 30 天。任一证据失效都需要相应的重新验证。
5. **人工放行。** 记录合格 RC、源码 SHA、三个摘要、验收运行编号、全量恢复记录、变更说明与回滚负责人。核对正式版没有未解决的高优先级缺陷。用单独审批运行 Release，填 `version=v0.1.0`、`candidate=v0.1.0-rc.1`、`quality_run=<验收工作流数字编号>`。该编号来自 Actions URL 的 `/runs/` 后面，不是构建编号。
6. **核对发行物。** [发布校验脚本](../scripts/release_gate.py) 核对构建及验收的工作流、来源、触发方式和结果，重新比较 Git 标签、原始构建记录、Release 清单、模板和镜像摘要。验收必须对应当前 main 提交。从 RC 源码到当前 main 只允许同步 Compose，重新渲染结果须一致。其他改动需要新 RC。正式标签直接指向经验证的镜像清单和 RC 源码，镜像内部版本标签仍可能显示 RC。发布后通过 PR 再次同步正式附件。

## 复核测试证据

在仓库根目录执行下列本地检查。准备好项目锁定的依赖、Chromium、独立测试 Redis 和已构建的候选镜像。使用一个新的临时目录，避免覆盖上次报告。

```bash
output=$(mktemp -d)
uv run --project backend python -m unittest scripts.dev_test scripts.compose_test scripts.release_test scripts.qa_test
uv run --project sandbox --locked python -m unittest scripts.qa_visual_test
(cd backend && uv run --locked python -m tests.agents.evaluation && uv run --locked python -m tests.agents.evaluation_files)
(cd frontend && CI=true NEXAFLOW_E2E_REDIS_URL="${NEXAFLOW_TEST_REDIS_URL:?}" bun run test:e2e)
uv run --project sandbox --locked python -m scripts.qa_visual --image "${SANDBOX_IMAGE:?}" --output "$output/visual"
python3 -m scripts.rehearse_upgrade --app "${APP_IMAGE:?}" --database "${PG_IMAGE:?}" \
  --previous-app "${PREVIOUS_APP_IMAGE:?}" --previous-database "${PREVIOUS_PG_IMAGE:?}"
python3 -m scripts.qa_load --database "$PG_IMAGE" --output "$output/load.json"
```

使用 Python 3.11 及以上。所有镜像要预先拉取，压测默认使用 [vendor-images.toml](../deploy/vendor-images.toml) 中固定摘要的 Redis。开发时如只有上个版本的 Alembic 编号，可用 `--previous-revision` 替换 `--previous-app`，报告中须注明使用了当前代码重建旧结构。正式演练使用旧镜像。上述脚本不读取生产连接或生产备份。

| 证据 | 判定与边界 |
| --- | --- |
| 浏览器 | 使用临时 API、独立数据库、合成模型与文件执行替身，经过真实会话、权限、事件、上传下载和预览逻辑。失败时查看 `playwright-results`。PPT 改版后回读两个历史版本并比对首版截图 |
| 模型和文件 | [任务集](AGENT_EVALUATION_CASES.json) 包含四类交付和多轮改版。每个样本最多 1200 秒，整套最多 10 个 Run，任务和文件均需全部通过。若以后增加非必需任务，另行审查综合通过率门槛，建议至少 95%。每轮结束核算上报用量，未上报或超额时停止，单轮仍可能超支。详见[指标口径](AGENT_EVALUATION.md) |
| 固定样稿 | 容器内渲染四类中文文件并比较缩略图。尺寸变更、任一通道差值超过 32 的像素占比超过 0.3%，或一个 64 像素方块内变化超过 12% 均失败。检查 `document-visual-diff` 的实际图、预期图与差异图。确有设计变更时用 `--record` 另存到新目录，人工复核后经 PR 更新 `sandbox/tests/visual/`。自由设计的文稿另外抽查分页、重叠、截断和可编辑性 |
| 数据库 | 隔离网络中用新镜像验证空库、Alembic head 与模型一致。旧库写入合成成员、模型、知识库绑定、Agent、工作流、历史 Run、事件及附件。用 `pg_dump -Fc` 和 `pg_restore` 在新库升级两次，在旧库恢复并用旧应用确认版本，再从恢复后的库重新导出、升级。每一步回读关键字段和附件内容。逻辑恢复不覆盖原地替换扩展二进制和外部存储 |
| 阶梯负载 | 每档新建空 PostgreSQL 和 Redis，运行本地模拟模型、HTTP、SSE、两个真实 Celery Worker。8、32、100 表示提交数。每档预期取消 1 个、排队过期 1 个，其余成功。检查 429、4 个工作空间首轮公平调度、8 次重复投递与 P95 不超过 150 秒。这个上限供回归使用，不能据此承诺生产并发或真实模型延迟 |
| 长时间观察 | 先核对运行中应用、数据库和沙箱镜像的标签与摘要。每分钟探测一次预发布站点，连续 24 小时至少 1440 次，成功率至少 99.9%，单次超过 10 秒算失败。连续 3 次失败提前终止，最后一次必须成功。每小时复核服务身份、启动时间和健康状态，并运行一次独立的 8 请求压测。观察结束后再次复核。小时压测使用临时服务，不会向预发布业务库灌入负载 |

下载 `quality-report` 后打开 `index.html`。报告读取最近 25 次工作流中的有效历史记录，数字变化基于上一次有数据的值。缺项不补零。报告与 `metrics.json` 保留 30 天，不上传原始命令、客户内容、登录数据、真实生成文件或运行轨迹。出现反复报错或成本明显增长时，在受控 QA 环境核对对应任务，必要时暂停晋升。测试账号的历史数据按预发布环境的保留策略清理。

## 生产部署与观察

1. 变更负责人准备维护窗口、回滚负责人、时间预算和上一个可用版本。先在独立环境使用经过授权的脱敏副本演练全量恢复，记录耗时和允许的数据恢复点。对比用户权限、历史文件、知识库检索、已发布快照和队列状态。Kata 隔离与资源容量需要在目标 Linux 主机单独验收，见[执行环境检查](../deploy/opensandbox/README.md)。
2. 取得部署授权后暂停新增任务及外部触发，等待在途任务结束，核对暂停中的审批和计划任务。冻结写入，保存同一时点的 PostgreSQL 全库（含 `platform_secrets`）、Redis 持久化数据、Qdrant 集合快照、上传目录或对象存储版本、私有部署配置、旧附件与镜像摘要。加密保管，抽检可恢复性，禁止把备份上传到 Actions。
3. 下载新的三个附件，先运行 `sha256sum --check SHA256SUMS`，再迁入原站点配置。在副本上确认 PostgreSQL 扩展、上传目录 UID 10001 读写权限、Redis 持久化数据和 OpenSandbox 版本。Qdrant 1.19 到 1.21 按 1.19 → 1.20 → 1.21 逐个次版本验证。按[部署说明](DEPLOYMENT.md)在原目录执行 `docker compose config --quiet`、`docker compose pull`、`docker compose up -d --wait`。核对迁移退出码与八个常驻服务。只保留一个后台 Beat。
4. 手动运行 Production readiness，或在受控机器上使用下列只读命令。连续两分钟每 30 秒检查一次 JSON 健康状态和包含密码输入框的登录页，拒绝重定向。Actions 失败时产生错误注解，值班人员需订阅工作流失败通知。部署不自动开启定时监控。

```bash
output=$(mktemp -d)
QA_SITE_URL="${PRODUCTION_SITE_URL:?}" python3 -m scripts.qa_health --seconds 120 --interval 30 --output "$output/health.json"
```

5. 确认历史会话、权限和文件可读，按授权用专用业务账号抽检登录、问答、知识引用、文件和工作流。分批恢复流量。观察 5xx 比例、同类路由响应时间、积压任务、Agent 成功率、沙箱占用及回收、内存、连接数与磁盘。私网抓取 `/metrics`，通过 OTLP 观察 Worker，见[运行可靠性](RUN_RELIABILITY.md)。长连接单独看首包耗时。站点可达不代表后台任务正常。

## 异常处理和回滚

- **发布中断。** 保留失败日志，核对 Git 标签、GitHub Release、三个仓库标签及各自摘要。复用已成功步骤时仅重跑失败的只读检查。已有同名镜像时构建和晋升均会拒绝写入。部分标签已发布时冻结版本，由发布负责人确认后改用新版本，禁止覆盖标签掩盖差异。
- **验收失败。** 停止晋升，先确认数据集、模型、资源和镜像版本。修复代码经 PR 和 CI 后创建下一个 RC，并完整重验。证据过期、缺少授权或无法恢复备份时不要上线。
- **上线异常。** 出现数据错误、权限串用、迁移失败、持续健康检查失败或任务无法恢复时停止放量和写入。保留升级后的数据库、文件和诊断记录，核对升级后新增写入，防止丢失新数据或重复外部调用。只有确认读写兼容时才可只回退应用镜像。
- **数据回退。** 经负责人确认，在独立目录恢复同一备份时点的全部存储与旧配置，使用旧镜像先检查数据库版本、用户、队列、检索、会话和附件。确认新旧实例不会同时消费同一队列或触发相同计划，再切换流量、恢复任务并重新运行只读验收。记录实际恢复时间与数据差异。
