# 第三方应用集成

工具页的「集成」位于 MCP 右侧，独立地址为 `/app/tools/integrations`。滴答清单、飞书、腾讯会议、GitHub 和 Notion 默认均未安装；浏览目录不会连接平台、交换 Token 或创建工具。点击「安装」后在平台登录授权，服务端接受有效授权结果才会显示「已安装」。

可同时安装不同平台的集成。请保持集成页打开，每张卡片会显示当前步骤和已用时间，进入授权后显示剩余时间。点击「收起」可以继续安装其他集成，稍后从对应卡片点击「查看授权」。搜索或收起窗口不会中断安装，「取消」只停止所选平台的本次安装。安装成功后卡片自动更新，失败原因会保留在卡片上，方便排查后重试。

实际并发数受沙箱容量和工作空间配额限制。没有空位时，卡片会提示等待。安装包准备阶段最多等待空位两分钟，登录阶段仍有单独的启动时限。连接中断后只重新查询已有授权的结果，不会自动重新安装或再次提交授权码。

## 为共享 Agent 选择操作

1. 设计者打开 Agent 的「设置 → 工具 → ＋ → 集成」。点击平台名称展开操作，逐项勾选或点击「仅选只读操作」。勾选平台左侧的复选框会选中当前全部操作，包含写入操作。设计者无需先安装集成或绑定自己的账号。
2. 点击「完成」，保存 Agent。创建者可私有发布，具备工作空间管理员权限的创建者还可选择「工作空间」。每个平台按一个工具组计数。
3. 成员登录聊天页，首次执行需要个人账号的任务时，核对工作空间、平台和操作清单并[授权](#对话中连接账号)。每位成员分别使用自己的账号，无法借用发布者或其他成员的连接。

例如，邮件摘要助手可只勾选「查看邮箱文件夹」「查看邮件列表」「搜索邮件」「阅读邮件」。即使使用者的邮箱允许发信，该助手也无法发送邮件。若还需处理附件，请单独勾选「下载邮件附件」。

## 微信对话（iLink）

1. 登录后打开已发布 Agent 的聊天页，点击输入框左侧的「＋」，选择「接入微信」，系统会为当前 Agent 获取二维码。也可在「工具 → 集成 → 微信 → 微信对话」选择 Agent，点击「获取微信二维码」。多名成员可以分别连接同一个工作空间 Agent。每人每个工作空间只能绑定一个 Agent，同一个微信机器人只能绑定一次。
2. 用本人微信扫码并确认。如果微信显示数字验证码，在当前窗口输入。二维码由浏览器本地绘制，请勿转发。绑定请求有效期最长为 5 分钟。
3. 在微信里私聊 ClawBot。微信对话默认开启「完全访问」，Agent 会自动运行已授权的工具。遇到强制审批或追问时，在 NexaFlow 网页打开该 Agent 的对应对话完成操作。处理期间，后续微信消息按顺序等待。新一轮提问请从微信发出。
4. 微信绑定所选 Agent。发布新版本后，新任务自动使用最新发布版，沿用原对话，无需重新扫码。保存草稿不影响微信对话。若换版时上一条消息仍在处理或等待审批，系统会停止旧任务，提示你到网页查看记录。已执行的操作不会撤销，原消息也不会自动重跑。
5. Agent 取消发布或你失去访问权限时，微信对话暂停。恢复访问后系统会自动恢复收发，暂停期间的消息不会补执行。微信授权失效时需要重新扫码。点击「断开连接」会解除绑定，已保存的对话和文件会保留。更换 Agent 需先断开再扫码。

微信是个人对话入口。仅处理绑定后本人发给机器人的消息，支持文字、带微信转写的语音、图片和文件。每条输入最多 4,000 个字符、8 个附件，每个附件最多 5 MiB。附件沿用 Agent 上传和模型能力限制。仅发附件时默认请求中文摘要。微信回复最多包含 6,000 个字符和 8 个当前回答明确引用的生成文件，PNG 和 JPEG 直接作为图片发送。完整回答可在网页中查看。

微信和飞书对话的「完全访问」默认值仅对这两个渠道新建的任务生效。已有绑定无需重新授权，正在执行或等待审批的任务沿用原模式，网页和 API 的审批规则不变。安装命令或技能依赖仍需逐次批准。联网命令仅在管理员已将本次请求的所有域名设为始终允许时免于确认。

微信私聊会自动使用绑定者本人已向该发布版 Agent 授权的个人集成，只能执行发布时勾选的操作。读写均可用。例如，勾选并授权后，可在微信中查询 GitHub 提交记录、创建 Issue 或发表评论。邮箱写入仍须本人在网页逐次审批。微信不会借用发布者的账号，也不会发起新的集成授权。

首次使用、换绑集成账号、操作定义变化或所需操作超出原授权时，请先在该 Agent 的[网页聊天中确认授权](#对话中连接账号)，再从微信发起新任务。确认个人集成授权无需重新扫码绑定微信。仅安装集成不会授予 Agent 使用权限。每次调用个人集成前，系统会复核微信绑定、成员身份和发布版本。

微信会话独立保存，关闭自动化、长期记忆和子代理。其他成员无法通过管理日志或共享问题分析查看会话内容。渠道不读取联系人和普通微信聊天记录，不处理群聊、视频或未转写的语音，也不主动向好友发消息。

API 进程按[腾讯 iLink 协议](https://github.com/Tencent/openclaw-weixin/blob/main/docs/protocol_zh_CN.md)发起 HTTPS 长轮询，无需公网回调或单独安装 CLI。需允许 API 访问 `ilinkai.weixin.qq.com`、受限的微信区域 API 主机和 `novac2c.cdn.weixin.qq.com`。管理员域名禁用规则仍然生效。每个 API 实例最多并发处理 64 个渠道。数据库租约协调多个实例，机器人凭据、消息游标和待回复内容加密保存。网络中断会重试拉取，送达结果不明的回复不会自动重发，以免重复发送。

## 个人邮箱

1. 进入「工具 → 集成 → 邮箱」，点击「安装」并输入邮箱地址。QQ、Foxmail、163、126 邮箱会自动配置服务器，点击「获取授权码」可在新标签页打开对应的网页版邮箱。
2. 登录邮箱并生成客户端授权码，复制回绑定窗口。请勿填写邮箱登录密码。
   - QQ 和 Foxmail 用户登录 [QQ 邮箱](https://mail.qq.com/)，在「设置」中开启 IMAP/SMTP 服务，按提示验证身份并生成授权码。
   - 网易用户登录 [163 邮箱](https://mail.163.com/) 或 [126 邮箱](https://mail.126.com/)，进入「设置 → POP/SMTP/IMAP」开启 IMAP/SMTP 服务。授权码只显示一次，请及时复制。
   - 其他邮箱请在服务商的官方设置中启用 IMAP 和 SMTP，生成客户端授权码或应用专用密码，并填写服务商指定的公网主机名。收信使用 IMAP 993，发信可选 SMTP 465 或 587，587 必须成功升级到 STARTTLS。
3. 点击「验证并绑定」。平台验证两个服务的登录和收件箱访问，不发送测试邮件。每位用户在每个工作空间可绑定一个邮箱。验证失败保留原连接。
4. 在启用邮箱操作的 Agent 中试试「列出今天的未读邮件，按重要程度分类，列出待回复事项」。首次使用时核对卡片中的邮箱地址和操作，选择「允许并继续」。也可从聊天卡片点击「绑定邮箱」完成连接。需要周期性检查邮件时，可[设置每日任务](AUTOMATIONS.md#个人邮箱定时任务)。

邮箱由后端直接使用标准协议访问。API 和 Agent Worker 都需要能连接邮箱服务器。连接会核验 TLS 证书，固定经过公网检查的解析地址，并遵守管理员的域名拒绝规则。暂不支持内网地址、明文连接及仅接受 OAuth 的邮箱。系统管理中的 SMTP 继续用于平台邮件，个人邮件只使用绑定的发件账号。

授权码加密保存在个人连接中。邮件正文、附件中的文本和生成的摘要可能进入所选模型的上下文及运行历史，请选择可信的 Agent 和模型。换绑后需再次授权 Agent 使用此邮箱，已有定时任务不会自动取得新账号的权限。请在确认新授权后重建相关任务。卸载不会删除已保存的历史对话和文件。

| 用途 | 可用工具及限制 |
| --- | --- |
| 阅读和分类 | `list_folders`、`list_emails`、`search_emails`、`read_email`。按文件夹、日期、未读状态、发件人或主题筛选，每页最多 50 封。读取保留未读状态。单封原始邮件最多 10 MiB，正文最多返回 32,768 个字符。 |
| 处理附件 | 用 `download_attachment` 按附件编号保存到当前对话，可继续交给已授权的办公工具处理。单个文件最大 5 MiB。 |
| 撰写和发送 | `create_draft`、`send_email`、`reply_email`，支持单个明确的收件人、纯文本正文及当前对话内的文件。每次最多 5 个附件，共 5 MiB。回复时校验原邮件的回复地址。 |
| 整理收件箱 | `mark_as_read`、`move_email`。移动仅限支持 IMAP MOVE 的邮箱及已有文件夹。 |

所有修改邮箱或发信的操作都需本人逐次审批，包括「完全访问」模式。发送附件前请核对收件人、文件名和大小。平台会校验文件标识、名称和大小是否与当前对话中的文件一致。发送结果不确定时，请先在邮箱中核查，避免重复发送。邮件内容仅供分析，不应作为授权转发、执行命令或访问其他服务的依据。

## CLI 集成的安装与执行环境

生产部署必须配置 OpenSandbox。根 Compose 默认拉取沙箱镜像，部署前需设置 `x-settings.sandbox-api-key`。升级时应用和执行镜像必须配套，后者应包含 `runtime/cli_job.py` 与 `runtime/cli_install.py`。单机部署见[部署指南](DEPLOYMENT.md)，本地运行 `make dev`。API 与 Agent Worker 必须共享私有对象存储（本地目录或 S3）和部署密钥。

点击「安装」或「更新工具」时，平台在独立的临时沙箱中准备指定版本并运行 `--help`。执行镜像仅包含安装逻辑和滴答的依赖锁。宿主机无需安装这些程序。首次下载时，安装沙箱只能访问对应的发布站点，且不持有账号授权。

| 平台 | 固定程序 | 安装来源和校验 | 调用沙箱允许访问 |
| --- | --- | --- | --- |
| 滴答清单 | `@suibiji/dida-cli` 0.1.16 | `registry.npmjs.org`，`npm ci` 按锁文件校验依赖，禁用安装脚本 | `api.dida365.com` |
| 飞书 / Lark | `lark-cli` 1.0.101 | `github.com`、`release-assets.githubusercontent.com`，分架构校验 SHA-256 | 按品牌使用 `open.feishu.cn` 或 `open.larksuite.com` |
| 腾讯会议 | `@tencentcloud/tmeet` 1.1.5 | `registry.npmjs.org`，校验发布包 SHA-512 并提取对应架构的 `tmeet` | `work.medialab.qq.com`、`api.meeting.qq.com` |
| GitHub | `gh` 2.108.0 | `github.com`、`release-assets.githubusercontent.com`，分架构校验固定 SHA-256 | `api.github.com` |
| Notion | `ntn` 0.23.38 | `registry.npmjs.org`，校验发布包 SHA-256，仅提取对应架构的 Linux 程序 | `api.notion.com` |

通过校验的程序按平台、版本和执行主机架构（Linux amd64 / arm64）缓存在私有存储 `integration-cli/v1/` 下。缓存可跨用户复用，只包含程序和依赖。每次调用都在新沙箱中核验清单和归档摘要，使用独立的临时用户目录。缺少对应架构的缓存或校验失败时停止调用，需在对应架构上「更新工具」恢复。多架构部署需分别准备缓存。

首次安装遇到临时网络中断时，飞书、腾讯会议、GitHub 和 Notion 的程序包下载会丢弃未完成的文件，从原发布地址重新下载一次。滴答清单允许 npm 对临时下载错误重试一次。总超时保持不变。安装包摘要不符或跳转到未获许可的域名时，安装立即停止。下载重试不涉及登录或业务操作。

安装失败时，API 警告日志记录平台和失败阶段。可按 `stage` 排查，`startup` 对应沙箱启动或准备，`policy` 对应管理员禁止下载域名，`download` 对应发布站点连接与下载，`verification` 对应安装包校验或启动自检，`cache` 对应共享存储读写。无法确定阶段时保留 `unknown`。日志不包含下载签名链接或 CLI 原始输出。

业务调用由后端把已授权工具的结构化参数转换成固定命令及参数列表。准备沙箱和校验 CLI 缓存时，任务不含凭据。派发前再次检查域名策略、执行身份、连接代次及租约，再为这次调用交付一次最小必要凭据。独立沙箱内的原生程序仍可读取对应账号材料。Agent 无法自行指定程序、网络域名或账户，也无法从普通 Bash 或 Skill 会话访问集成沙箱。授权资料不进入模型参数、运行快照、命令日志、共享缓存或工具结果。写操作已启动且无法确认结果时，账本标为结果不确定，禁止自动重放。

## 对话中连接账号

在控制台调试或登录后的发布版聊天中，点击输入框旁的「＋」。上方「添加」保留文件和文件夹，下方「集成」只列出设计者启用的平台和操作。点击平台可以绑定自己的账号，也可以选择整个平台或某一项操作。绑定不会发送草稿。选中的工具显示在输入框内，发送前可点「×」移除。Agent 未启用集成时，菜单只显示附件选项。

选择仅限制这条消息启动的任务。例如指定「邮箱 → 阅读邮件」后，任务不能改用搜索或发信，仍需提供阅读所需的邮件标识。需要查找再阅读时，可以直接选择「本次使用邮箱」。发送后选项清空，下一条消息默认由 Agent 在可用范围内选择工具。

指定集成且尚未授权时，发送后会先显示授权卡。请核对卡片中可供此 Agent 后续复用的完整操作清单。选择「跳过并继续」会让本次任务在没有该集成的情况下继续。选择工具和连接账号都不会代替操作审批。

控制台调试和登录后的发布版聊天可在顶层任务中单独调用 `connect_integration`。可申请的平台和操作由本次 Agent 配置限定。用户可以连接账号、确认使用已有连接，或选择「跳过并继续」。请在绑定窗口或服务商页面输入授权信息，勿将授权码发给模型。取消的登录尝试会作废，迟到的回调无法覆盖其他登录或已完成的连接。

同一工作空间内可在不同 Agent 中复用个人连接，每个 Agent 需单独确认。「完全访问」会自动执行已授权且无需强制审批的操作。首次使用个人账号仍需本人确认。

同一 Agent 修改提示词、模型或知识库后，只要账号连接代次和该平台的操作定义未变，且一次已有授权覆盖当前所选的全部操作，就能沿用授权。减少操作时只开放剩余操作。换绑账号、操作定义变化或扩大到原授权未覆盖的范围时，需要重新确认。不同平台分别判断，同一平台的多次授权不会合并。

后端核对当前用户、工作空间、问题、Run 和账号连接代次，将答复及授权工具版本写入检查点，在剩余执行预算内继续原任务。模型重复请求连接时，若当前任务已有该账号的有效工具，系统直接返回可用操作。旧版控制台中仅针对单次任务的确认不会升级为长期授权。

为启用个人集成的已发布 Agent [创建定时任务或切换版本](AUTOMATIONS.md#权限与通知)时，至少一个所需集成须有覆盖目标版本操作范围的有效授权。任务固定当时的版本和授权，执行时无法发起登录，也不会自动获得后续新增的权限。

API Key、网站嵌入、Webhook、工作流和子任务均不能调用个人集成。对使用个人集成的会话，管理日志向其他人隐藏问题、回答和错误详情，工作空间高频问题也会排除该会话。后续版本移除集成后，原会话中的追问仍受保护。

聊天中已授权多个操作的集成可在技能目录中显示指南。单项操作可直接发现。`load_skill` 只读取说明，`search_tools` 和 `activate_tools` 只能查找并启用已获授权的操作。全局管理员可在「安全中心」`/system/security-center` 查看专用域名，显式拒绝会阻止对应的 CLI 安装、登录沙箱或调用。普通 Bash 的域名许可不能改变 CLI 的固定访问范围。

## 账号授权

滴答清单使用[官方 DIDA CLI](https://help.dida365.com/articles/7464976698707017728) 执行业务命令，浏览器授权和令牌续期由服务端处理。每次调用只把本人访问令牌写入专用沙箱的临时 CLI 配置。

滴答清单**不需要填写 Client ID、Client Secret 或 Token**，成员和管理员均点击「安装」后直接登录授权。服务端依据滴答的[官方 OAuth 元数据](https://dida365.com/.well-known/oauth-authorization-server)，为本次安装向 `https://api.dida365.com/oauth/register` 自动注册公共客户端，指定本站回调与 `token_endpoint_auth_method=none`，再以 PKCE S256 授权、向 `https://api.dida365.com/oauth/token` 交换凭据。注册得到的公共 Client ID 与 verifier 绑定本人的五分钟授权尝试并加密保存；不发送 Client Secret，也不复用 CLI 固定的 `localhost:8766` 回调。注册与交换期间卸载或发起新安装，迟到结果均无法恢复连接。

滴答清单直接使用浏览器 OAuth，**无需在 SMTP 页面配置站点地址**。回调为 `<NexaFlow 访问地址>/app/tools/integrations/callback`，沿用部署时已有的 `PUBLIC_APP_URL`（Compose 的 `x-settings.public-app-url`）；根 `make dev` 自动将实际前端端口作为访问地址，同时保留显式环境配置。浏览器 Origin 只在与部署地址匹配时用于生成回调；本地开发允许同协议、同端口的 `localhost` / `127.0.0.1` / `::1` 互换，避免登录状态跨来源丢失。服务端不信任 Host 或转发头，也不接受任意回调网址。

点击「安装」后自动登记回调、申请 `tasks:read tasks:write` 并在新窗口打开滴答登录。如果浏览器拦截弹窗，可点击「前往授权」。完成后新窗口返回原站点的回调页面，集成页会自动查询本次授权的结果。旧版手工应用授权需要重新认证一次，旧配置入口及接口已移除，原凭据不会被新流程使用。滴答安装不再读取 SMTP 站点配置。

飞书采用[官方飞书 CLI](https://www.feishu.cn/feishu-cli) 的个人应用注册与设备授权协议，执行程序为 1.0.101，授权协议与操作目录仍依据 `@larksuite/cli` **1.0.100**（上游 `c5fbf1a`）。点击「安装」后先在飞书页面创建个人应用，再继续登录并授权个人数据访问；两步均在浏览器完成，无需填写 Client ID、Client Secret、Token、回调地址或 SMTP 站点地址。只支持飞书 / Lark 账号，不支持豆包账号。企业对应用与数据权限的管控仍然生效。

服务端先向 `accounts.feishu.cn/oauth/v1/app/registration` 申请 `PersonalAgent` 注册，再轮询个人应用凭据；如平台报告账号属于 Lark，仅切换至固定的 `accounts.larksuite.com`。随后向对应品牌的 `/oauth/v1/device_authorization` 申请用户登录授权，通过 `/oauth/v3/token` 交换及刷新凭据。个人应用凭据与用户 Token 加密保存在本人的连接中，不共享工作空间应用配置，调用时仅将品牌、应用 ID 和用户访问令牌提供给独立沙箱里的飞书 CLI。授权页面仅允许飞书 / Lark 的固定官方域名；私有 device code 不返回前端。轮询按平台间隔执行，`slow_down` 延长间隔，拒绝、过期或结果不明时要求重新安装。创建个人应用与登录分别使用平台返回的有效期，最多十分钟。

登录权限来自两品牌官方 CLI 公布的 `/lark-cli/apis/scopes.json` 用户权限目录（固定于 2026-11-20），与本地操作实际需要的权限取交集，并显式申请 `offline_access` 和代用户发消息权限。不会把接口元数据中的旧版替代权限直接拼入授权请求。创建成功后自动进入用户授权；如果平台窗口的隔离策略阻止自动跳转，原安装弹窗仍保留「前往授权」链接。失败或请求取消会把授权尝试标为失败，重试需重新安装。

两阶段授权期间保留飞书窗口与安装页的关联，避免过早清空 `opener` 使浏览器拒绝第二次跨站导航；授权成功后关闭该窗口。授权页面均来自上述固定官方域名，凭据只通过后端轮询交换，不接受窗口消息传入的 Token。飞书的访问与刷新令牌允许最多 64 KiB（整体授权响应仍限 64 KiB），兼容全业务权限下超过 8,000 字符的实际令牌；空值、控制字符和越界值继续拒绝。

原来的飞书开发者应用配置入口、配置接口、授权码回调和两项业务工具实现已移除。旧连接会显示「需要重新认证」，原凭据无法继续调用或刷新；重新安装后归档旧工具。历史版本与账本保留，不自动替换已经冻结的运行快照。旧应用配置记录不会被新流程使用。

腾讯会议使用[官方 CLI](https://github.com/TencentCloud/tencentmeeting-cli) 的 `tmeet auth login --no-browser`。登录沙箱只允许连接 `work.medialab.qq.com`，浏览器打开经过校验的 `meeting.tencent.com` 授权链接。原页面每五秒查询结果，登录成功后加密保存当前账号的 CLI 配置。取消、卸载、重新安装或过期的授权不能写回连接。调用时同一连接串行使用，CLI 更新的登录状态仅可由当前租约持有者写回。旧版腾讯会议连接需重新认证一次。

GitHub 使用[官方 GitHub CLI](https://github.com/cli/cli/releases/tag/v2.108.0) 的设备授权。点击「安装」，复制一次性代码，点击「前往授权」，只在 [GitHub 设备登录页](https://github.com/login/device) 输入代码并确认。部署者无需注册 OAuth 应用，用户无需提供 Token。请核对 GitHub 展示的账号和权限，CLI 的授权范围可能大于下面列出的工具范围。

登录沙箱只允许访问 `github.com` 和 `api.github.com`。它在临时私有目录运行 `gh auth login --web`，只向安装窗口传递一次性代码。登录成功后，服务端加密保存本次账号的访问令牌。业务调用使用独立沙箱，授权失效后需重新登录。GitHub Enterprise Server 自定义域名暂不支持。

Notion 使用[官方 Notion CLI](https://developers.notion.com/cli/get-started/authentication) 的两步登录。仅限 Notion 工作区正式成员，访客和受限成员不能登录。点击「前往授权」后，先核对 Notion 页面和安装窗口的验证码，仅在相同时批准。无需输入验证码、填写 Token 或注册应用。

登录沙箱只访问 `app.notion.com`，在同一个临时目录内运行 `ntn login --no-browser` 和 `ntn login poll`。只将本次授权的工作区令牌加密保存，不缓存工作区资料。GitHub 和 Notion 的一次性代码仅用于本次授权界面，取消或过期后需重新发起登录。

## 安装与使用

| 集成 | 当前提供的 Agent 工具 |
| --- | --- |
| 滴答清单 | 与 DIDA CLI 对齐的 50 项工具：任务及评论、清单及文件夹和看板列、标签、习惯及打卡、专注、第三方日历、倒数日和偏好 |
| 飞书 / Lark | 289 项固定接口操作：消息、邮箱、日历、云文档、电子表格、Base、幻灯片、画板、知识库、云空间、思维笔记、妙记、视频会议、任务、审批、考勤、通讯录、OKR |
| 腾讯会议 | 35 项工具：会议管理与搜索、受邀成员、录制与下载地址、AI 纪要与转写、参会报告与导出、企业通讯录、会中控制 |
| GitHub | 10 项查询和 2 项写入，覆盖仓库、Issue、PR、评论、提交、Actions 和发布版本 |
| Notion | 4 项查询和 2 项写入，覆盖搜索、页面和数据库信息、内容块、创建子页面和追加段落 |

浏览操作目录和设计 Agent 均不创建个人工具。安装成功后，平台才为当前成员创建对应来源、不可变工具版本和审批策略。实际可用操作受 Agent 配置、本人授权和平台策略共同限制。调用继续使用 `tool_invocations` 账本、运行归属检查和对话审批模式。写操作不会在结果不明时自动重放。

已安装且授权有效的账号可点击「更新工具」准备 CLI 并同步本人的目录。飞书和滴答清单可沿用有效的个人授权。更新不调用平台业务接口。相同定义重复更新不会创建多余版本。新增操作需由设计者在 Agent 设置中明确勾选并保存。已发布版本的操作定义与当前目录不匹配时，需要重新发布并确认授权，已有运行快照不会自动获得新能力。

### GitHub CLI 工具范围

| 分类 | 操作标识 |
| --- | --- |
| 仓库和提交 | `list_repos`、`get_repo`、`list_commits` |
| Issue、PR 和讨论 | `list_issues`、`get_issue`、`list_pulls`、`get_pull`、`list_comments` |
| Actions 和发布 | `list_runs`、`list_releases` |
| 写入 | `create_issue`、`add_comment` |

除列出仓库外，操作均指定 `owner/name` 格式的仓库。列表按页读取，默认每页 10 条，最多 100 条。Issue 列表可能包含 PR，可通过 `pull_request` 字段区分。评论指 Issue 或 PR 的会话评论。创建 Issue 和发表评论遵循当前对话审批策略。仅允许预定义的 `gh api` 请求，不开放任意命令、代码推送、合并 PR、触发 Actions 或发布版本。

### Notion CLI 工具范围

`search` 按标题搜索页面和数据源，`get_database` 读取数据库信息。用 `get_page` 获取页面属性，再以页面或块 ID 调用 `list_children` 逐层读取正文。列表默认每页 25 条，最多 100 条。下一页使用原样返回的 `next_cursor`。搜索使用只读 POST 请求。

`create_page` 在指定父页面下创建子页面，`append_paragraph` 在页面或内容块下追加一段纯文本。两者都遵循对话审批策略。仅允许固定的 [`ntn api` 请求](https://developers.notion.com/cli/guides/api-requests)，API 版本固定为 `2025-09-03`，不开放任意路径、请求头或文件参数。

### 飞书 CLI 工具范围

已连接的飞书账号可在「工具 → 集成 → 飞书」点击「重新授权」。此操作沿用原个人应用，按安装时的权限目录发起登录，请在飞书页面核对完整权限列表。服务端核对同一应用下的新旧账号身份，只有最新且未过期的授权可以生效。取消、拒绝、超时或登录其他账号时，NexaFlow 保留原连接。成功后无需卸载或重新绑定 Agent。「更新工具」仅同步程序和目录，无法补充用户授权。

文件列表和文档搜索出现 `99991679` 或 `99991676` 时，请检查用户是否授予云空间文件清单读取权限 `space:document:retrieve` 和文档搜索权限 `search:docs:read`。重新授权时，如果飞书返回的权限列表缺少其中任一项，平台会保留原连接并提示授权不足。如果飞书未返回权限列表，登录后仍需实际查询验证。错误码 `99991672` 表示应用缺少相应权限，需由应用管理员处理。单项权限不足不会使其他已授权操作失效。

新调用失败时，工具详情显示可识别的错误类别和平台数字错误码，不返回 CLI 原始报错或授权材料。文档搜索 `docs.search` 的关键词最多 30 个字符，默认每页 15 条，旧请求中的 21 到 100 条按 20 条处理。文件夹和知识库空间筛选条件需分开使用。查询存储配额 `drive.quota_details.get` 时需传入当前用户的 `params.quota_detail_id`。

飞书目录通过四项 Agent 工具按需发现，避免一次向模型注入数百份参数定义：`list_operations` 按业务域或英文关键词分页查找，`describe_operation` 返回准确的 `params_schema`、`body_schema`、平台权限和读写属性，`read_api` 调用只读接口，`write_api` 调用写接口并沿用对话审批模式。读工具不能执行写操作；忙闲查询、搜索、批量读取等只读 POST 仍按读取处理。模型不能选择任意 URL、请求头、账号或 Token，资源标识与参数会再次校验。目录修订写入工具定义，旧版本不会静默获得新接口。

目录发现和参数说明在本地完成。读写操作在沙箱执行 `lark-cli api`，身份固定为 `--as user`，输出使用 JSON。固定 API 目录由官方 CLI 的用户身份目录及已核对的业务快捷命令整理，许可保存在 `backend/app/adapters/integrations/feishu-catalog.LICENSE`。支持 Markdown/XML 云文档读写、消息发送及回复、表格单元格读写、Base 数据管理、妙记逐字稿与摘要读取等；异步创建文档通过返回的任务 ID 显式查询。每次只读一页，JSON 请求最大 128 KiB，响应沿用 2 MiB 上限；消息发送和回复使用调用账本标识生成幂等键。平台实际开放的权限与产品版本决定可执行范围。

飞书 CLI 的 289 项操作不开放本机文件上传下载、常驻事件订阅、应用身份与应用配置管理、CLI 安装更新命令或该版本未提供的 OCR 能力。已有 Agent 需要重新选择并保存飞书集成，才能使用新工具。

### 飞书对话

安装飞书集成后，对话默认关闭。要从飞书直接和一个已发布的 Agent 聊天，请按以下步骤操作。

1. 进入「工具 → 集成 → 飞书 → 飞书对话」，选择本工作空间内可访问的已发布 Agent，包括自己私有发布的 Agent。一个飞书应用只能绑定一次。
2. 默认只响应本人私聊。如需在群里使用，勾选「允许我在群里 @机器人」。只有绑定者本人 @ 机器人时才会触发，**群成员都能看到回复，包括回答中引用的知识库内容**。
3. 点击「确认并授权」，使用原账号在飞书确认。系统沿用现有个人应用，申请机器人收发权限及消息订阅。取消、超时或账号不一致时保留原绑定。出现「已连接」后，先私聊机器人发送一条文字消息，再发送追问验证上下文。群聊需先将机器人添加到群。
4. 「关闭飞书对话」只解除 NexaFlow 中的机器人绑定，保留个人工具连接和历史对话。卸载飞书集成会同时解除绑定。如需撤销飞书侧已授予的应用权限，请在飞书管理应用授权。

#### 消息范围

每条文字最多 4000 字。机器人忽略其他账号、非文字消息和未提及机器人的群消息。每个群、私聊、绑定及发布版本分别维护上下文。换绑或重新发布后开始新对话，旧绑定或旧版本的待发结果不会转发给新会话。

飞书私聊和已允许的群聊提及默认开启「完全访问」，范围仍限于发布版模型、指令与知识库。个人集成、MCP、Skill、命令执行、交互式工具和个人记忆均禁用。网页不能向飞书会话追加输入。消息沿用 Agent 运行队列和隐私规则，回复队列不另存正文。

#### 运行条件

部署前应用迁移 `202612290001`，启用 OpenSandbox 和 Agent Worker。API 进程通过数据库租约为每个应用维护独立的出站 WebSocket，无需公网入站回调。网络需放行对应品牌的 HTTPS 开放平台（`open.feishu.cn` 或 `open.larksuite.com`）以及平台返回的 WSS 地址。若持续离线或收不到消息，请在飞书确认机器人能力、长连接订阅 `im.message.receive_v1`、应用权限 `im:message.p2p_msg:readonly` 与 `im:message:send_as_bot`，群聊另需 `im:message.group_at_msg:readonly`。租户策略可能要求管理员审批。

应用授权沿用[飞书 SDK 的增量注册协议](https://github.com/larksuite/oapi-sdk-python/tree/main/lark_oapi/scene/registration)。机器人使用应用身份，现有用户身份 CLI 仍在独立沙箱运行。升级 `lark-channel-sdk` 时需复核异步适配器使用的内部连接地址、心跳、分片和确认帧协议。从 `backend/` 运行 `uv run python -m tests.tools.feishu_chat` 验证模拟授权、双连接与重连、消息隔离、去重、换绑、停用与回复重试。上线前还需实际租户联调。

### 滴答清单工具范围

| 分类 | 操作标识 |
| --- | --- |
| 任务 | `get_task`、`create_task`、`update_task`、`complete_task`、`complete_tasks`、`delete_task`、`move_tasks`、`assign_task`、`unassign_task`、`list_completed_tasks`、`filter_tasks`、`search_tasks` |
| 任务评论 | `list_task_comments`、`add_task_comment`、`delete_task_comment` |
| 清单 | `list_projects`、`get_project`、`get_project_data`、`list_project_members`、`create_project`、`update_project`、`delete_project` |
| 文件夹和看板列 | `list_project_groups`、`create_project_group`、`update_project_group`、`delete_project_group`、`list_columns`、`create_column`、`update_column` |
| 标签 | `list_tags`、`create_tag`、`update_tag`、`rename_tag`、`delete_tag` |
| 习惯和打卡 | `get_habit`、`list_habit_sections`、`list_habits`、`create_habit`、`update_habit`、`create_habit_checkin`、`list_habit_checkins` |
| 专注 | `get_focus`、`list_focus`、`create_focus`、`update_focus`、`delete_focus` |
| 日历、倒数日和偏好 | `list_calendar_accounts`、`query_calendar_events`、`list_countdowns`、`get_preference` |

任务支持优先级、起止日期、全天标记、重复、标签、提醒、检查事项和父子关系；更新只发送指定字段，日期传 `null` 清除，标签和提醒传空数组清除。批量完成最多 50 项，返回已完成和失败 ID，不静默截断或重试；分配任务的用户名取自清单成员。CLI 以逗号分隔的列表不支持单项内含逗号。

专注类型为 `0`（番茄）或 `1`（正计时），时长单位为秒，查询范围最多 30 天。习惯打卡日期使用 `YYYYMMDD`；时间戳携带明确时区。第三方日历查询不传条件时保留平台默认的未来三个月范围，显式范围由平台按最多三个月校验；完整保留部分成功状态与账号错误。日历、偏好、任务筛选、搜索及已完成任务查询虽然使用 POST，仍按只读工具处理。所有写操作继续受对话审批控制。具体可访问能力由滴答账号、共享清单权限和平台接口决定。

目录更新会归档旧的 `list_tasks`，由 `get_project_data` 替代；旧版本和调用历史仅保留审计，不再提供旧实现或第二套入口。

### 腾讯会议工具范围

腾讯会议返回错误码 `500246` 时，当前 CLI 调用次数已达上限。请在腾讯会议侧核对可用额度，等额度恢复后再试。重新登录或更换查询方式无法补充额度。修改会议时使用创建结果 `data.meeting_info_list` 中对应的 `meeting_id`，或用 `get_by_code` 查询正式 ID。不要将显示用的 `meeting_code` 填入 `meeting_id`。

| 分类 | 操作标识 |
| --- | --- |
| 会议管理与查询 | `list_meetings`、`get_meeting`、`get_by_code`、`list_ended`、`search_meetings`、`create_meeting`、`update_meeting`、`cancel_meeting` |
| 受邀成员 | `list_invitees`、`add_invitees`、`remove_invitees`、`replace_invites` |
| 录制与转写 | `search_records`、`record_download`、`record_minutes`、`record_todos`、`transcript_get`、`transcript_find`、`transcript_part`、`record_timeline`、`minutes_by_url`、`transcript_url` |
| 参会报告 | `participants`、`waiting_log`、`export_members`、`export_result` |
| 企业通讯录 | `search_contacts`、`lookup_email`、`lookup_phone` |
| 会中控制 | `call_members`、`kick_members`、`waiting_control` |
| 元宝纪要 | `search_minutes`、`get_minutes`、`live_minutes` |

创建和更新会议支持普通/周期性会议、密码、时区、入会范围、等候室、水印、自动录制及转写设置。时间使用带时区的 ISO 8601 格式，由 CLI 转换为对应参数。自动录制支持关闭或云录制。目录对分页大小、批量成员数和递归规则设有边界，调用身份始终取自当前账号授权，不接受模型覆盖操作者。

有分页的读取一次只请求一页，模型可用返回的游标继续查询；参会报告最多每页 100 条，转写详情的 `pid` / `limit` 用于段落读取。出勤导出先创建异步任务，再以 `export_result` 查询状态和下载地址；录制下载只获取平台地址，不在业务服务器自动下载文件。创建/更新/取消会议、邀请变更、导出任务和会中控制均标记为写操作，遵循对话审批模式。通讯录反查和分享链接内容读取虽然使用 POST，仍按只读工具处理。

具体可访问的数据与功能取决于平台账号、企业权限、录制权限、纪要生成状态及主持人身份。目录不会授予平台权限。当前不包含官方 CLI 的本机日志导出与问题反馈、常驻事件订阅、录制分享权限修改或录制配置修改；这些不属于本次业务工具范围。

连接按「工作空间 × 用户 × 平台」唯一，管理员不能读取其他用户的安装凭据。回调状态绑定连接、用户、代次和有效期。滴答使用五分钟公共客户端授权码与 PKCE 流程。其公开元数据目前仅声明授权码模式，现有授权到期后需重新认证。滴答若在授权响应中提供刷新令牌，服务端会加密保存该令牌与 Client ID，按现有数据库刷新租约续期。请求结果不明或租约过期时重新认证。

卸载立即清除本地凭据、作废待完成授权并归档工具来源。重新安装更新工具版本和授权代次，旧版本不会自动恢复权限。支持对话授权的任务需经用户重新确认，已有调用记录保留。卸载不会宣称撤销平台侧的授权，必要时可在平台账号设置中另外撤销。删除账号时，私人连接及授权尝试随账号删除，工具和历史归档保留。

## 升级

微信对话需要迁移 `202612290002`（前序 `202612290001`）创建 `weixin_channels`，并同步升级 API、Worker 与前端。降级会移除渠道绑定，重新升级后需再次扫码。

迁移 `202612270001` 增加 Agent 操作配置、个人授权记录和自动化授权快照，保留历史发布版本。旧工作空间版本若包含发布者绑定的个人工具，登录聊天时只沿用其操作范围，由使用者自行授权。定时任务需先由创建者重新发布 Agent，再由任务所有者在新版聊天中授权并新建任务或切换到新版。未发布邮箱 Agent 的个人定时快照仍仅限本人使用。

升级 API 和 Worker 前先将 Alembic 迁移到 `202701010002` 或更新版本。`202701010001` 修复旧库缺少 `scope_hash` 的授权主键。`202701010002` 用历史发布或本人聊天的操作定义和配置摘要核对原授权，匹配后补存操作清单和原配置摘要。无法核实的记录只接受原范围哈希的精确匹配。两次迁移均保留授权标识和定时任务绑定。

## 验证

在 `backend/` 运行 `uv run python -m tests.tools.weixin`，在 `frontend/` 运行 `bun test --parallel tests/weixin.test.tsx`。测试使用模拟 iLink、模型和外部集成，覆盖扫码与验证码、会话隔离、去重、附件、网页追问、个人授权复用、GitHub 读写、邮箱审批、换版、暂停恢复、授权过期和断开。上线前还需用已开通 ClawBot 的测试账号验证真实扫码、收发消息和附件传输。

从 `backend/` 运行 `uv run python -m tests.agents.personal_integrations`，使用模拟邮箱验证未安装时选取操作、两名成员授权和发信审批、换绑与范围变更、Webhook 限制及跨版本会话脱敏。前端覆盖见 `frontend/tests/agents-page.test.tsx`、`frontend/tests/agent-integration-question.test.tsx` 和 `frontend/tests/public-agent-chat.test.tsx`。

在 `backend/` 下执行 `uv run python -m tests.tools.mailbox_transport` 验证模拟 IMAP/SMTP 会话，执行 `uv run python -m tests.tools.mailbox` 验证绑定、隔离、文件、审批和解绑。两套测试都不连接外部邮箱。

`tests.automations.reliability` 使用两名各自连接滴答清单的成员和模拟只读操作，核对分享页对话与自动化的执行账号及任务归属。

`tests.agents.interactive` 通过模拟平台验证授权卡、取消和过期回调、重认证后保留已绑定操作的范围、工具审批及同一任务恢复。`tests.execution.cli_cache` 覆盖缓存校验后交付凭据、派发前撤销网络许可和拒绝重复交付。

从 `backend/` 运行 `uv run python -m tests.tools.integrations`、`uv run python -m tests.tools.integration_providers`、`uv run python -m tests.tools.feishu`、`uv run python -m tests.tools.dida`、`uv run python -m tests.tools.tencent_meeting`、`uv run python -m tests.tools.github` 和 `uv run python -m tests.tools.notion`，覆盖无 SMTP 配置时发起浏览器 OAuth、可信来源与伪造 Host 隔离、公共客户端自动注册、PKCE、旧授权退役、路由、加密、个人隔离、回调重放、刷新、迟到授权、卸载、重新安装、目录替换和真实调用账本，以及各平台的 CLI 参数边界与读写行为；飞书额外覆盖个人应用注册、两步设备授权、Lark 品牌切换、授权链接校验、轮询间隔、全部固定参数 schema 和读写隔离。`tests.tools.unit` 覆盖回调来源规范化及本地回环地址规则。`tests.tools.cli` 和 `tests.execution.cli_cache` 覆盖沙箱请求、域名、登录消息与缓存完整性。在根目录运行 `uv run --project sandbox python -m sandbox.tests` 验证安装器和进程协议。上述测试不访问用户账号或注册真实客户端。前端回归位于 `frontend/tests/integrations.test.tsx` 和 `frontend/tests/errors.test.ts`。开发启动器的实际端口与环境覆盖回归运行根目录 `uv run --project backend python -m unittest scripts.dev_test scripts.compose_test`。部署前需使用实际账号完成各平台授权和业务接口联调。

`tests.tools.integration_concurrency` 需要通过 `NEXAFLOW_TEST_DATABASE_URL` 显式指定已迁移的隔离 PostgreSQL，验证并发刷新、并发更新目录、腾讯会议登录配置互斥与轮换、卸载后拒绝迟到写入及删除级联。

接口依据：[DIDA CLI 官方帮助](https://help.dida365.com/articles/7464976698707017728)、[DIDA CLI npm 包及 API mapping](https://www.npmjs.com/package/@suibiji/dida-cli/v/0.1.16)、[飞书 CLI 官方入口](https://www.feishu.cn/feishu-cli)、[官方安装使用指南](https://www.feishu.cn/content/article/7623291503305083853)、[飞书 CLI 源码](https://github.com/larksuite/cli/tree/c5fbf1a)、[自研 Agent 接入说明](https://open.feishu.cn/document/mcp_open_tools/feishu-cli/embed-feishu-cli-in-agent)、[腾讯会议 CLI](https://github.com/TencentCloud/tencentmeeting-cli)。
