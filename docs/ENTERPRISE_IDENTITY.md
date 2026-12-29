# 企业登录部署说明

NexaFlow 支持飞书、钉钉、企业微信和通用 OpenID Connect（OIDC）。每个工作空间
可以分别配置这四种连接，每种最多一个。全局管理员在「系统管理 → 企业登录」
（`/system/identity`）选择工作空间和登录平台。

## 账号与权限

- **启用前先在身份源限制应用访问范围。** 获准登录的人首次登录时，会在此工作空间
  自动获得独立的普通成员账号。请特别检查身份源是否允许自助注册。
- 同一连接下的同一身份再次登录时复用该账号。不同连接分别开户，即使同名或邮箱相同
  也不会合并。企业账号使用系统生成的用户名和 `@sso.nexaflow.invalid` 占位邮箱。
- 管理页和 API 均不再提供企业身份列表、改绑或解绑。升级不批量改写历史关联。
  旧版本中手动停用的企业身份仍会被拒绝登录（`identity_disabled`），新版管理页无法恢复。
  升级前请核实手动改绑的账号归属和需要恢复的停用记录。
- 在用户管理中停用账号或移除工作空间成员资格后，该身份无法再进入此工作空间。
  在身份源中移除应用访问权限可以阻止后续授权。已有 NexaFlow 会话需另行撤销。
- 停用连接会撤销该连接的登录会话及待完成的授权。以相同配置重新启用后仍复用原账号。
  更换应用 ID、企业标识、OIDC Issuer 或 Client ID 会清除该连接的旧身份映射，
  下次登录时重新开户，原账号、成员关系和内容仍然保留。仅轮换密钥不会重新开户。

## 上线前配置

1. 将 `PUBLIC_APP_URL` 设为用户访问 NexaFlow 的 HTTPS Origin，例如
   `https://nexaflow.example.com`，不含路径、查询参数或片段。
2. 执行 Alembic 迁移。`202612290003` 扩展了连接类型约束。数据库中仍有 OIDC
   连接时，迁移会阻止降级，即使连接已停用。回退前请备份并核对相关数据。
3. 在所选工作空间保存连接，可先取消勾选「启用企业登录」。将页面给出的回调地址
   或授权回调域登记到服务商后台。配置好访问范围后再启用。
4. 在登录页或复制的工作空间登录地址测试首次登录、退出及再次登录。
   首次登录应获得普通成员权限，再次登录应显示同一用户名。

登录入口与回调均从 `PUBLIC_APP_URL` 生成。浏览器先在回调所属站点写入 HttpOnly
Cookie，再跳转到服务商。调试时混用 `localhost` 与 `127.0.0.1` 可能导致
Cookie 丢失并返回 `invalid_state`。

## 通用 OIDC

1. 在身份源创建支持授权码模式和 PKCE（S256）的机密 Web 客户端。注册完整的
   重定向 URI，例如 `https://nexaflow.example.com/api/v1/auth/enterprise/callback/oidc`。
   使用标准 GET 查询参数回调。令牌端点需支持 `client_secret_basic` 或
   `client_secret_post`。
2. 在「选择登录平台 → 通用 OIDC」填写显示名称、Client ID、Client Secret 和
   Issuer URL。显示名称会出现在登录按钮上。Issuer 必须与发现文档的 `issuer`
   完全一致，包括路径和末尾的斜杠。系统自动拼接 `/.well-known/openid-configuration`。
3. 启用并保存时，服务器会检查发现文档。更换 Issuer 或 Client ID 时要重新填写密钥。
   服务器须能解析所有端点并访问发现文档、令牌和 JWKS 端点。用户浏览器也须能访问
   授权端点与 NexaFlow 的回调地址。

**内网部署**可以直接填写内网域名或 IP，支持自定义端口，例如
`http://keycloak.internal:8080/realms/staff` 或 `https://192.168.1.20:8443/realms/staff`。
无需额外的环境开关。只有 Issuer 解析到内网时，发现的端点才可以使用内网地址。
内网范围包括 RFC 1918 私有 IPv4 地址和 IPv6 ULA。系统仍拒绝回环、链路本地和
常见云元数据地址。服务端请求会固定到通过校验的 IP，不跟随重定向。

**优先使用 HTTPS。** 选择 HTTPS 时，所有端点都要使用 HTTPS，服务器必须信任相应证书。
HTTP 会明文传输密钥和令牌，发现文档和验签公钥也可能被篡改。仅在可信、隔离的网络中
使用 HTTP。HTTP Issuer 的授权、令牌和 JWKS 端点须与 Issuer 使用相同主机名或 IP。
此设置仅适用于身份源，生产环境的 NexaFlow 站点和回调地址仍须使用 HTTPS。

| 身份源 | Issuer URL 示例或获取方式 |
| --- | --- |
| Keycloak | `https://sso.example.com/realms/staff` |
| Authing | 使用对应应用的 OIDC 配置中公布的 Issuer，保留其路径 |
| Okta | 使用对应授权服务器的 Issuer，例如 `https://company.okta.com/oauth2/default` |
| Microsoft Entra ID（Azure AD） | `https://login.microsoftonline.com/<租户 GUID>/v2.0`，须指定租户，不能使用 `common` |

NexaFlow 请求 `openid profile email`。服务器用发现文档指定的 JWKS 验证 ID Token
的非对称签名，校验签发方、受众、授权方、时间、`nonce` 和 `sub`。
ID Token 的时间校验允许最多 60 秒的时钟偏差。同一连接以 `sub` 识别用户。
显示名依次取 `name`、`preferred_username` 或 `sub`。
仅在 `email_verified` 为真时记录邮箱作为身份资料。登录不依赖 UserInfo 接口。

## 飞书、钉钉和企业微信

飞书和钉钉登记完整的重定向 URL。企业微信在 Web 登录授权回调域中填写页面提供的
域名及端口，并设置可信域名、应用的企业可信 IP 和应用可见范围。三家均需授予应用
读取当前用户基础身份的权限。回调路径为 `/api/v1/auth/enterprise/callback/{provider}`，
其中 `provider` 为 `feishu`、`dingtalk` 或 `wecom`。参见
[企业微信新版登录组件说明](https://developer.work.weixin.qq.com/document/path/98152)。

三家均使用新版授权流程：飞书使用 `accounts.feishu.cn/open-apis/authen/v1/authorize`
及 `accounts.feishu.cn/oauth/v3/token`；企业微信使用
`login.work.weixin.qq.com/wwlogin/sso/login`；钉钉使用
`login.dingtalk.com/oauth2/auth`。系统不再加载旧飞书二维码 SDK 或调用旧 passport 接口。

飞书使用服务端保管 App Secret 的机密客户端授权。当前[授权码文档](https://open.feishu.cn/document/common-capabilities/sso/api/obtain-oauth-code)
注明，该授权入口的 PKCE 暂时需搭配 v2 token 接口，因此本系统的 v3 链路不携带
`code_challenge` 或 `code_verifier`；继续校验一次性 `state` 和浏览器 HttpOnly nonce，
并在服务端使用 App Secret 换取令牌。应用必须使用自己的 App ID / App Secret。

## 安全行为

- 应用密钥使用 `MODEL_SECRET_KEY` 加密保存，接口只返回末四位提示。
- 授权请求使用一次性 `state` 和浏览器 HttpOnly nonce，应用密钥只在服务端使用。
- 回调会校验租户。飞书、钉钉和企业微信使用固定的 HTTPS 端点。OIDC 将发现结果、
  PKCE 校验值及配置版本加密保存在一次性登录状态中，配置改动后需重新发起授权。
- 企业微信的应用 `access_token` 按企业及应用密钥区分，在 Redis 中加密共享缓存；
  以服务商返回的 `expires_in` 提前 60 秒过期，并以分布式锁合并并发刷新。同一应用
  用于多个工作空间连接时复用缓存，修改密钥后使用独立缓存。平台明确返回 token
  无效或过期时最多刷新并重试一次，授权码错误不重试，非企业成员仍拒绝登录。
  缓存不可用时拒绝登录，不退回每次获取令牌的路径。参见
  [官方缓存及提前失效要求](https://developer.work.weixin.qq.com/document/path/91039)。
- 登录入口按来源 IP 限流；限流存储不可用时拒绝发起登录。
- 提供方失败会记录请求阶段、HTTP 状态和数字错误码到系统日志，不保存授权码、
  token、密钥或可能回显这些数据的原始错误描述。
