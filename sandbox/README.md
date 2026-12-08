# Sandbox

NexaFlow 的独立 OpenSandbox 执行环境。这里的运行代码打包进执行镜像，
由后端通过 execution port 调用，不直接导入业务后端。

```text
sandbox/
├── runtime/                 # 容器内运行代码
│   ├── job.py               # JSON 任务入口
│   ├── command.py           # Bash 监督、文件恢复与导出
│   ├── artifact_check.py    # 生成文件检查
│   ├── mcp_bridge.py        # stdio MCP 到 HTTP 的桥接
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
镜像保留 `/opt/nexaflow/job.py`、`command.py`、`mcp_bridge.py` 和
`self_check.py` 等原有入口，通过符号链接指向 `runtime/`，后端调用路径保持兼容。
容器与真实 OpenSandbox 验证见 [部署说明](../deploy/opensandbox/README.md)。
