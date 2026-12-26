# 前端架构与交互约定

前端使用 Next.js App Router、React、TypeScript、Tailwind CSS 和 shadcn/ui，由 Bun 管理脚本。页面路由委托给按功能划分的组件，语言、主题、会话和消息中心由 Provider 管理。开发代理与检查命令见[前端 README](../frontend/README.md)，后端分层见[模块化单体](MODULAR_MONOLITH.md)。

## 目录与职责

以下路径相对于 `frontend/`，仅列稳定入口：

| 目录或入口 | 职责 |
| --- | --- |
| `src/app/` | App Router 页面、布局、全局样式与首屏主题初始化 |
| `src/components/` | 按功能分包的页面组件与共享 UI；`ui/` 为基础组件 |
| `src/contexts/` | 会话、语言、主题和消息中心状态；`app-providers.tsx` 组合 Provider |
| `src/lib/api/`、`src/lib/api-client.ts` | 按功能划分的 API 调用、鉴权、错误处理与会话续期 |
| `src/i18n/` | 简体中文、繁体中文和英文词典 |
| `src/lib/theme-options.ts`、`src/app/globals.css` | 外观选项、校验与主题令牌 |
| `public/file-preview/` | 开发与构建前生成的文本、图片、Mermaid、Markdown、PDF 和 Office 预览资源 |
| `tests/`、`e2e/` | Bun/DOM 回归与 Playwright 浏览器流程 |

## 路由与页面状态

| 路由组 | 页面与布局 |
| --- | --- |
| `(auth)` | 登录、企业登录回调、忘记密码与重置密码 |
| `(platform)/app` | 应用、知识库、模型、工具、自动化与消息中心；共享 SessionGate 和 TopBar |
| `(platform)/workflow` | Workflow 全屏画布，使用 SessionGate |
| `(dashboard)/system` | 用户、工作空间、团队、审计、治理和企业身份等系统管理页面 |
| `(public)` | 已发布应用聊天、项目、专属 API 文档和邀请接受页 |

可独立访问的页面必须有稳定的 `src/app/` 路由；对话框与响应式面板继续用组件状态。应用详情和知识库详情使用深路由，`src/lib/agent-views.ts`、`knowledge-views.ts` 集中处理视图路径，使刷新和前进后退恢复同一页面。上传向导通过路由状态和共享 Provider 串联选文件、解析与分段预览。

`(public)` 是路由分组名称。已发布应用的对话和个人项目仍要求登录、工作空间成员资格与应用访问权限。Agent 首次发布默认选中「私有」，仅创建者可通过 `/chat/[id]` 使用。发布到工作空间后，成员可登录访问。通过「发布设置」或「重新发布」可更改范围。私有发布隐藏分享、API 凭据和网站嵌入入口。权限细节见[HTTP API](API.md)。

## 会话与流式交互

`SessionProvider` 管理访问令牌、当前用户、工作空间、续期和强制改密；`SessionGate` 处理登录跳转、加载、账号错误与改密弹窗。刷新令牌保存在 HttpOnly Cookie，跨标签页续期使用 Web Locks。修改密码后等待会话恢复再关闭弹窗，保存按钮在此期间保持等待状态，避免页面重载打断凭据轮换。

功能 API 统一通过 `lib/api/*` 和 `api-client.ts`，凭据在派发时读取，同一会话的并发 401 共用一次刷新。默认同源请求由 Next.js 将 `/api` 代理到 FastAPI；代理地址与分离托管配置见前端 README。

Agent 和工作流先创建 Run，再用 `fetch` 携带登录凭据订阅 SSE。可在 Chrome 开发者工具的 Network 面板中选中 `/runs/{run_id}/stream` 请求，在 EventStream 标签页查看事件名与数据。前端按持久事件游标、Worker epoch 和实时水位合并快照与增量，保留较新的答案和过程，不以迟到的审批响应覆盖终态。公开页面只展示安全投影；来源标签、文件卡片与后续输入按回答轮次归属。具体恢复、取消与幂等规则见[运行可靠性](RUN_RELIABILITY.md)。

已发布 Agent 和工作流的历史侧栏将等待审批、回答或填写表单的对话集中在「需要处理」，恢复执行后回到原分组。当前页面观察到后台运行成功后显示未读圆点，打开对话即清除。未读提示不跨刷新或设备保存。

通过对话的「更多」菜单可在所属分组内置顶、取消置顶或重命名。名称为 1 至 100 个字符的单行文本，历史搜索保留对原问答的匹配。迁移 `202612260001` 在 `chat_conversations` 增加 `title` 和 `pinned`，按应用、使用者和对话保存，不改变项目归属和运行记录。

## 外观、文案与响应式布局

明暗模式、调色板、字体、圆角、密度、侧边栏、布局和内容宽度分别持久化，各自覆盖独立变量。`src/app/layout.tsx` 在首次绘制前将 class 和 `data-*` 写入 `<html>`，并先铺设背景，避免首屏闪烁。`ThemeProvider` 保持状态与浏览器地址栏颜色同步。

- 调色板在 `globals.css` 定义 `[data-palette]` 令牌，在 `theme-options.ts` 注册；暗色选择器同时匹配嵌套预览。色板通过嵌套 `data-palette` 读取自身令牌，不手绘颜色，也不使用携带 `light-dark()` 的自定义属性。
- 浏览器地址栏颜色由首屏脚本和 Provider 管理，不声明 `viewport.themeColor`，避免 hydration 覆盖当前调色板；`viewportFit: "cover"` 为安全区样式提供前提。
- 所有用户可见文案通过 `t()`，新文案同时加入三种词典；适用于标签、aria-label、错误与通知。
- `< sm`（640px）使用底部导航，`< md`（768px）宽表切换为卡片。通过 `useMediaQuery` 和 `PHONE_NAV_QUERY` / `PHONE_LIST_QUERY` 只挂载对应版式，避免 `hidden` 属性与响应式样式冲突。
- 手机页面无横向溢出，可点元素至少约 40px，固定底栏和操作条保留安全区；使用 `pb-safe`，浮动操作避开底部导航。

## 文件与预览

文件选择、文件夹拖入、对话工作文件和版本交付沿用[对话文件](PROJECT_FILES.md)的隔离规则。对话、项目文件和自动化执行结果共用右侧预览面板，单个文件上限为 5 MiB。除 HTML、PDF、DOCX、XLSX 和 PPTX 外，还支持以下格式。

- Markdown（`.md`、`.markdown`）、TXT、LOG、代码和配置文件可以复制原文。Markdown、代码、配置和结构化文本可切换到源码。代码高亮、JSON/JSONL 折叠最多处理 50,000 个字符，超限或解析失败时显示原文。
- CSV/TSV 表格最多显示前 501 行和 50 列，超出时提示截断。
- PNG、JPEG、GIF、WebP、SVG 和 Mermaid（`.mmd`、`.mermaid`）支持缩放。SVG 和 Mermaid 也可以查看源码。
- ZIP 仅展示目录树、文件数和大小，最多 2,500 个条目、32 层目录，不解压文件。

生成的 HTML、文本、图片、Mermaid 和文档渲染器放在不透明的 sandbox iframe 中，不授予 `allow-same-origin`，不在宿主挂载文件 HTML，也不把登录或下载令牌传给 viewer。Markdown、图片、PDF 和 Office 依赖只从本站 `/file-preview/` 加载。

`scripts/build-file-preview.ts` 在 `bun run dev` 和 `bun run build` 前生成 gitignored 资源；开发时只修改 viewer 后，运行 `bun run build:file-preview` 更新资源。镜像沿用既有 `public/` 复制步骤。

## 验证入口

常用 typecheck、lint、测试、构建和浏览器命令集中在[前端 README](../frontend/README.md#常用检查)。按改动选择相关测试和页面状态，视觉改动还需检查布局、裁剪、响应式与交互。

- `bun test --parallel` 保持每个文件的 DOM 隔离；DOM 测试保留 `/* @jsxImportSource react */`，通过 `bunfig.toml` 加载 happy-dom，复用 `tests/helpers/dom.tsx`。
- 覆盖率由 `scripts/coverage.sh` 串行运行 `bun test --isolate --coverage`，门槛为 99%；Bun 并行覆盖聚合会失真。
- 浏览器测试启动临时 SQLite API 和 Next.js，使用显式测试 Redis，不能指向业务数据。代理请求头、来源标签和流重连分别有独立回归。
