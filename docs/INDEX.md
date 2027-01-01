# NexaFlow 文档索引

本目录保留当前系统的使用、架构和运维说明。安装入口见仓库根 [README](../README.md)；技术层职责集中在架构文档，接口字段以运行中的 OpenAPI 为准。

## 安装与运行

| 文档 | 内容 |
| --- | --- |
| [部署说明](DEPLOYMENT.md) | 单机 Compose 安装、配置、升级、存储与容量 |
| [发布与回滚](RELEASE.md) | 质量门槛、候选版验收、镜像复用、上线观察与回滚 |
| [后端 README](../backend/README.md) | FastAPI 开发入口、Worker 角色、迁移和检查命令 |
| [前端 README](../frontend/README.md) | Next.js 开发、API 代理与检查命令 |
| [OpenSandbox 部署](../deploy/opensandbox/README.md) | 必选执行环境、网络边界、Kata 主机和执行平面检查 |

根 Compose 将 API、前端、后台 Worker 和 Agent Worker 分别运行在独立容器中，共享 PostgreSQL、Redis 和 Qdrant。部署须提供 OpenSandbox，默认启动本地控制面，也可配置外部主机。后台 Worker 的 Beat 保持单例。

## 开发与架构

| 文档 | 内容 |
| --- | --- |
| [模块化单体](MODULAR_MONOLITH.md) | 分层职责、公开接口、能力适配、基础设施和架构检查 |
| [HTTP API 与契约](API.md) | 认证、工作空间上下文、分页、路由入口和流式约定 |
| [前端](FRONTEND.md) | 路由与状态、[界面设计与交互规范](FRONTEND.md#界面设计与交互规范)、主题、三语文案与文件预览 |

## 功能指南

| 文档 | 内容 |
| --- | --- |
| [Agent 运行时](AGENTS_RUNTIME.md) | 模型/工具循环、能力目录、持久 Run、事件与上下文 |
| [工作流](WORKFLOWS.md) | 图校验、节点、固定版本、审批与暂停恢复 |
| [知识库](KNOWLEDGE.md) | 文档解析、索引、BM25/向量检索与检索评测 |
| [Skills](SKILLS.md) | 版本化包、渐进加载、脚本、依赖安装与内置指南 |
| [对话文件](PROJECT_FILES.md) | 文件夹/ZIP 导入、个人项目、工作文件、版本与交付 |
| [自动化与任务通知](AUTOMATIONS.md) | 定时与 Webhook、版本冻结、持久派发和个人通知 |
| [身份与工作空间](IDENTITY_WORKSPACE.md) | 登录会话、租户、团队、资源权限与账号删除 |
| [第三方应用集成](INTEGRATIONS.md) | 滴答清单、飞书/Lark、腾讯会议、GitHub 和 Notion 的安装、授权与工具范围 |
| [MCP](MCP.md) | HTTP/SSE 接入、OAuth、持久远端任务和副作用边界 |
| [模型供应商](model-providers.md) | 供应商目录、适配路径和单次输出预算 |
| [企业身份](ENTERPRISE_IDENTITY.md) | 飞书、钉钉、企业微信与通用 OIDC 登录配置 |

## 高级开发与运维

| 文档 | 内容 |
| --- | --- |
| [运行可靠性](RUN_RELIABILITY.md) | 幂等、检查点兼容、模型重试与追踪、租约、文件身份和资源准入 |
| [执行主机](EXECUTION_HOSTS.md) | 可选多主机配置、固定放置、容量与故障边界 |
| [可信扩展](EXTENSIONS.md) | 扩展 API、生命周期与部署时组合 |
| [Agent 评测用法](AGENT_EVALUATION.md) | 确定性回归、在线评测命令、数据集与结果判定 |
