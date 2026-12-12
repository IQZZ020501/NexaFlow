# Sandbox

NexaFlow 的独立 OpenSandbox 执行环境。这里的运行代码打包进执行镜像，
由后端通过 execution port 调用，不直接导入业务后端。

```text
sandbox/
├── runtime/                 # 容器内运行代码
│   ├── job.py               # JSON 任务入口
│   ├── command.py           # Bash 监督、文件恢复与导出
│   ├── environment.py       # 镜像内工具与依赖清单
│   ├── node/                # Node 工具和版本锁
│   ├── preview.py           # 单次命令内启动服务、检查、导出和停止
│   ├── snapshot.py          # Run 私有目录快照与恢复
│   ├── artifact_check.py    # 生成文件检查
│   ├── self_check.py        # 执行镜像自检
│   └── renderer_checks/     # 自检复用的文档读写与渲染检查
├── skills/                  # 内置技能指南及辅助脚本
├── tests/                   # 按职责划分的回归测试
├── pyproject.toml           # Python 依赖声明
├── uv.lock                  # 锁定的依赖版本
└── run_coverage.sh          # 运行代码覆盖率检查
```

`skills/` 的各技能用途见 [技能说明](skills/README.md)。本地 `.venv/` 由 uv 管理，
不提交到 Git，也不复制进镜像；镜像按锁文件独立安装依赖。

从仓库根目录运行：

```bash
uv run --project sandbox python -m sandbox.tests
bash sandbox/run_coverage.sh
make sandbox-image
```

单独检查一组测试时，例如命令执行：

```bash
uv run --project sandbox python -m unittest sandbox.tests.test_command
```

镜像构建文件是 [sandbox.Dockerfile](../deploy/dockerfiles/sandbox.Dockerfile)。
镜像保留 `/opt/nexaflow/job.py`、`command.py`、`artifact_check.py` 和
`self_check.py` 等入口，通过符号链接指向 `runtime/`，后端调用路径保持兼容。
容器与真实 OpenSandbox 验证见 [部署说明](../deploy/opensandbox/README.md)。

## 基础环境

所有 Run 统一使用基础环境 `base`。本地执行 `make dev-sandbox` 时，默认使用镜像 `nexaflow/execution:local`，可通过 `OPENSANDBOX_IMAGE` 指定镜像。

镜像提供 Bash、Python、Node、npm、pnpm、tsx、tsc、Git、rg、jq、yq、SQLite、ZIP、7z、LibreOffice、DuckDB、SciPy、Matplotlib、Seaborn 和 Plotly。
运行 `nexaflow-env` 可查看常用命令的实际路径、Python 和 Node 包版本以及 TypeScript 类型目录。未列出的程序可以用 `command -v` 检查。

Bash 的文件描述符软硬上限均为 128（`ulimit -Sn` 和 `ulimit -Hn`），子进程继承该限制。独立脚本任务和文件检查的上限均为 64。

## 命令示例

在同一条 Bash 命令内，`nexaflow-process` 管理命名的后台任务。`logs` 查看最近 30 KiB，`wait` 返回进程退出码，`stop` 结束进程组。两者都会输出日志尾部并删除临时日志。任务不会跨命令运行。

```bash
nexaflow-process start report python build_report.py
nexaflow-process status report
nexaflow-process logs report
nexaflow-process wait report
```

以下命令在 Run 的 `/workspace` 中执行。临时服务只在当前命令内提供回环访问。检查脚本能读取 `SERVICE_PID` 和 `PREVIEW_URL`，检查结束或命令超时后清理进程。聊天预览使用导出的独立 HTML，外部资源和服务端逻辑需要在沙箱内验证。

```bash
mkdir site
printf '<h1>Preview</h1>' > site/index.html
nexaflow-preview --port 8000 --html outputs/preview.html \
  --check 'curl -fsS "$PREVIEW_URL"' -- \
  python -m http.server 8000 --bind 127.0.0.1 -d site

nexaflow-snapshot save original site
nexaflow-snapshot restore original restored-site
cmp site/index.html restored-site/index.html
```

快照保存指定工作目录，最多 1024 项、合计 64 MiB，拒绝链接和特殊文件。恢复时核对内容哈希，只写入新目录。快照占用原有工作区配额，在沙箱销毁后失效。需要保留的文件请单独写入 `outputs/`。

普通 Bash 默认离线。按次安装依赖与临时联网使用两个独立审批工具，启用方式见[执行主机配置](../deploy/opensandbox/README.md#interactive-command-access)。
