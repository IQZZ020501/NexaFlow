# NexaFlow Frontend

NexaFlow 的 Web 前端，基于 Next.js 16 App Router、React 19、TypeScript、Bun、shadcn/ui 和 Tailwind CSS。

## 本地开发

```bash
bun install --frozen-lockfile
bun run dev
```

开发服务器默认监听 <http://localhost:3000>，并将 `/api`、`/health`、`/docs` 和 `/openapi.json` 转发到 `http://127.0.0.1:8000`。如需使用其他后端地址，设置 `NEXAFLOW_API_PROXY`。

开发模式自动允许本机网卡的 IPv4／IPv6 地址，以及 `10.0.0.0/8`、`172.16.0.0/12`、`192.168.0.0/16` 内网地址，无需逐个维护 IP。网卡地址在启动时读取，新增或变更后需重启开发服务器；使用自定义域名访问时，仍需在 `next.config.ts` 的 `allowedDevOrigins` 中添加该域名。此配置不影响生产模式。

## 常用检查

```bash
bun run typecheck
bun run lint
bun run test:proxy
bun test --parallel
bun run build
```

浏览器验证使用 `bunx playwright install chromium` 和 `bun run test:e2e`。测试启动临时 SQLite API 与 Next.js，默认使用本机 Redis 的 15 号库，可通过 `NEXAFLOW_E2E_REDIS_URL` 覆盖。

## 目录约定

- `src/app/`：App Router 页面，包含认证、平台、管理后台和已发布应用访问页。
- `src/components/`：共享组件与功能组件。
- `src/contexts/`：全局上下文和 Provider。
- `src/i18n/`：简体中文、繁体中文和英文词典。
- `src/lib/api/`：按功能拆分的 API 客户端。
- `tests/`：Bun 与 happy-dom 测试。

所有用户可见文案必须通过 `@/i18n` 的 `t()` 获取，并同步更新三种语言。

已发布 Agent 的 `/chat/[id]` 页面要求登录并属于所在工作空间。首次发布默认选择「私有」，仅创建者本人可访问。只有同时为工作空间管理员的创建者才能发布到「工作空间」，供全体成员使用。绑定个人邮箱的 Agent 只能私有发布，可由本人设置定时任务。

私有发布不支持 API Key、网站嵌入、Webhook 或工作流调用。工作空间发布的网站嵌入使用单独的 `/embed/[id]` 页面和限时会话，见[网站嵌入](../docs/API.md#网站嵌入)。独立系统的服务端接入使用应用 API Key。
