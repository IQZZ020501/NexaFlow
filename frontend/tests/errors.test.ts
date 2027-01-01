import { describe, expect, test } from "bun:test"

import { translate } from "./helpers/translations"
import {  type Language, type TFunction } from "@/i18n"
import { ApiError } from "@/lib/api-client"
import { getErrorMessage } from "@/lib/errors"

function tFor(language: Language): TFunction {
  return (key, values) => translate(language, key, values)
}

describe("API error localization", () => {
  test.each([
    [
      "Selected knowledge base is unavailable.",
      "知识库",
      "知識庫",
      "knowledge base",
    ],
    [
      "Referenced conversation is unavailable.",
      "引用的对话",
      "引用的對話",
      "referenced chat",
    ],
  ])(
    "localizes expired Agent chat selections for %s",
    (detail, hans, hant, en) => {
      const failure = new ApiError(422, detail)
      expect(getErrorMessage(failure, tFor("zh-Hans"))).toContain(hans)
      expect(getErrorMessage(failure, tFor("zh-Hant"))).toContain(hant)
      expect(getErrorMessage(failure, tFor("en"))).toContain(en)
    }
  )

  test.each([
    ["Model test failed with provider status 401.", "凭据", "憑證", "credentials"],
    ["Model test failed with provider status 403.", "权限", "權限", "permission"],
    ["Model test failed with provider status 404.", "模型名称", "模型名稱", "model name"],
    ["Model test failed with provider status 429: insufficient quota.", "额度", "額度", "quota"],
    ["Model test failed with provider status 503.", "暂时", "暫時", "temporarily"],
    ["Model test request failed: unsupported speech model.", "语音模型", "語音模型", "speech model"],
    ["Model test request failed: invalid response.", "响应", "回應", "response"],
    ["Knowledge model test failed with provider status 402.", "余额或额度", "餘額或額度", "quota"],
    ["Knowledge model test failed with provider status 429: insufficient quota.", "额度", "額度", "quota"],
    ["Knowledge model test failed with provider status 429.", "频率", "頻率", "rate limit"],
    ["Speech provider rejected the request (code 10105).", "错误码 10105", "錯誤碼 10105", "code 10105"],
    ["This OpenAI image model has been retired.", "已下线", "已下線", "retired"],
    ["Image prompt exceeds the provider limit of 256 characters.", "256 个字符", "256 個字元", "256 characters"],
    ["These Bedrock image models require us-west-2.", "us-west-2", "us-west-2", "us-west-2"],
  ] as const)("localizes model connection diagnostics for %s", (detail, hans, hant, english) => {
    const failure = new ApiError(400, detail)
    expect(getErrorMessage(failure, tFor("zh-Hans"))).toContain(hans)
    expect(getErrorMessage(failure, tFor("zh-Hant"))).toContain(hant)
    expect(getErrorMessage(failure, tFor("en"))).toContain(english)
  })

  test.each([
    ["402", "余额或额度不足", "餘額或額度不足", "quota"],
    ["402: insufficient quota.", "余额或额度不足", "餘額或額度不足", "quota"],
    ["429: insufficient quota.", "余额或额度不足", "餘額或額度不足", "quota"],
    ["429", "频率", "頻率", "rate limit"],
    ["401", "凭据", "憑證", "credentials"],
    ["403", "权限", "權限", "permission"],
    ["404", "模型名称", "模型名稱", "model name"],
    ["400: context length exceeded.", "上下文限制", "上下文限制", "context"],
    ["503: service unavailable.", "暂时", "暫時", "temporarily"],
    ["504", "超时", "逾時", "timed out"],
    ["422: private-value", "拒绝", "拒絕", "rejected"],
  ])("localizes Agent model errors for %s", (status, hans, hant, en) => {
    const error = new Error(`Provider returned status ${status}`)
    for (const [language, reason] of [
      ["zh-Hans", hans],
      ["zh-Hant", hant],
      ["en", en],
    ] as const) {
      const message = getErrorMessage(error, tFor(language))
      expect(message).toContain(reason)
      expect(message).toContain(`HTTP ${status.slice(0, 3)}`)
      expect(message).not.toContain("private-value")
    }
  })

  test("does not display raw model diagnostics in any language", () => {
    for (const language of ["en", "zh-Hans", "zh-Hant"] as const) {
      const knowledgeError = new ApiError(
        400, "Knowledge model test failed with provider status 402: private-id."
      )
      const message = getErrorMessage(knowledgeError, tFor(language))
      expect(message).toContain("HTTP 402")
      expect(message).not.toContain("private-id")
      for (const detail of [
        '402: {"message":"Insufficient Balance","request_id":"private-id"}',
        "429: rate limit.\nprivate-id",
        "invalid: private-id",
      ]) {
        const error = new Error(`Provider returned status ${detail}`)
        expect(getErrorMessage(error, tFor(language))).not.toContain("private-id")
      }
    }
  })

  test.each([
    ["Queued session input exceeds the Agent turn budget.", "轮数", "輪數", "turn limit"],
    ["Agent model returned an invalid response message.", "响应格式", "回應格式", "model response"],
    ["Agent model returned an invalid stream message.", "响应格式", "回應格式", "model response"],
    ["Agent model returned invalid tool call identifiers.", "工具调用", "工具呼叫", "tool call"],
    ["Agent context cannot fit the current interaction.", "工具", "工具", "tools"],
    ["Agent tool declarations cannot fit the compaction input.", "工具", "工具", "tools"],
    ["Agent compacted context exceeds the model window.", "压缩", "壓縮", "compact"],
    ["Agent context cannot fit the compaction instructions.", "压缩", "壓縮", "compact"],
    ["Agent context has no room for useful structured memory.", "压缩", "壓縮", "compact"],
    ["Agent context memory cannot fit without discarding retained details.", "压缩", "壓縮", "compact"],
    ["Context window settings are supported for LLMs only.", "语言模型", "語言模型", "language models"],
    ["Invalid integration scope for this task.", "集成", "整合", "integration"],
    ["Missing integration consent for this task.", "授权", "授權", "authorization"],
    ["Invalid integration grant for this task.", "授权", "授權", "authorization"],
    ["Workflow deadline exceeded.", "超时", "逾時", "timed out"],
    ["Workflow step limit exceeded.", "步骤", "步驟", "step limit"],
    ["Workflow model token budget exceeded.", "Token", "Token", "token limit"],
    ["Workflow knowledge base is unavailable.", "知识库", "知識庫", "knowledge base"],
  ] as const)("explains run failures: %s", (error, hans, hant, en) => {
    expect(getErrorMessage(new Error(error), tFor("zh-Hans"))).toContain(hans)
    expect(getErrorMessage(new Error(error), tFor("zh-Hant"))).toContain(hant)
    expect(getErrorMessage(new Error(error), tFor("en"))).toContain(en)
  })

  test.each([
    [403, "Only the task owner can authorize this integration.", "发起人", "發起人", "task owner"],
    [403, "Integration authorization request is no longer valid. Start a new task.", "失效", "失效", "no longer valid"],
    [422, "Agent PDF attachment has no extractable text.", "扫描", "掃描", "scanned"],
    [422, "Text input mode requires 'text' or a webhook mapping rule.", "任务提示词", "任務提示詞", "task prompt"],
    [422, "webhook_input_path must be a valid dotted key path.", "data.payload", "data.payload", "data.payload"],
    [422, "Mailbox IMAP authentication failed.", "IMAP", "IMAP", "IMAP"],
    [422, "Mailbox SMTP authentication failed.", "SMTP", "SMTP", "SMTP"],
    [422, "Mailbox connection failed.", "无法连接", "無法連線", "connect"],
    [422, "Mailbox verification timed out.", "超时", "逾時", "timed out"],
    [422, "Mailbox TLS verification failed.", "TLS", "TLS", "TLS"],
    [400, "MCP server authentication failed (HTTP 401).", "401", "401", "401"],
    [400, "MCP server access denied (HTTP 403).", "403", "403", "403"],
    [400, "MCP server connection failed.", "无法连接", "無法連線", "connect"],
    [400, "MCP server request timed out.", "超时", "逾時", "timed out"],
    [409, "Agent tool call is no longer awaiting approval.", "审批", "審批", "approval"],
    [409, "Only the latest message can be edited.", "最新", "最新", "latest"],
    [409, "Agent knowledge base access is no longer available.", "知识库", "知識庫", "knowledge base"],
  ] as const)("explains HTTP %i failures: %s", (status, detail, hans, hant, en) => {
    const error = new ApiError(status, detail)
    expect(getErrorMessage(error, tFor("zh-Hans"))).toContain(hans)
    expect(getErrorMessage(error, tFor("zh-Hant"))).toContain(hant)
    expect(getErrorMessage(error, tFor("en"))).toContain(en)
  })

  test("identifies the unavailable tool and localizes only known preflight reasons", () => {
    const failure = (detail: string) => new ApiError(
      409,
      `Tool 'Calendar' cannot run for access source 'public': ${detail} (tool_access_revoked).`
    )
    for (const language of ["zh-Hans", "zh-Hant", "en"] as const) {
      const t = tFor(language)
      const message = getErrorMessage(failure("Tool access was revoked."), t)
      expect(message).toContain("Calendar")
      expect(message).toContain(t("工具授权已撤销，请联系应用负责人。"))
      expect(getErrorMessage(failure("private-value"), t)).not.toContain("private-value")
    }
  })

  test("explains mailbox policy failures without exposing other forbidden resources", () => {
    const t = tFor("zh-Hans")
    expect(
      getErrorMessage(new ApiError(403, "Mailbox server is not allowed."), t)
    ).toBe("不允许连接该邮箱服务器，请检查主机名或联系管理员。")
    expect(
      getErrorMessage(
        new ApiError(403, "Mailbox access requires the account owner."),
        t
      )
    ).toBe("仅限邮箱绑定者本人使用。")
    expect(
      getErrorMessage(
        new ApiError(403, "Private agents do not support external access."),
        t
      )
    ).toBe("私有 Agent 不支持外部访问。")
    expect(
      getErrorMessage(
        new ApiError(422, "Mailbox agents are private and cannot be published."),
        t
      )
    ).toBe("绑定个人邮箱的 Agent 只能私有发布。")
    expect(
      getErrorMessage(
        new ApiError(409, "Mailbox agents can only be published privately."),
        t
      )
    ).toBe("绑定个人邮箱的 Agent 只能私有发布。")
    expect(getErrorMessage(new ApiError(403, "private"), t)).toBe(
      "资源不存在或无权访问"
    )
  })

  test.each([
    [
      "Reply recipient does not match the message.",
      "收件人与原邮件的回复地址不一致。",
      "收件者與原郵件的回覆地址不符。",
    ],
    [
      "Feishu user permission is missing. Ask the integration owner to reauthorize Feishu under Tools > Integrations. (code 99991676)",
      "飞书用户授权不足，请联系集成所有者在「工具 → 集成」中重新授权飞书。（错误码 99991676）",
      "飛書使用者授權不足，請聯絡整合擁有者在「工具 → 整合」中重新授權飛書。（錯誤碼 99991676）",
    ],
    [
      "The Feishu app lacks the required permission. Contact the app administrator. (code 99991672)",
      "飞书应用权限不足，请联系应用管理员。（错误码 99991672）",
      "飛書應用程式權限不足，請聯絡應用程式管理員。（錯誤碼 99991672）",
    ],
    [
      "Use the originally connected Feishu account. The existing connection was kept.",
      "请使用原先连接的飞书账号。已保留原连接。",
      "請使用原先連線的飛書帳號。已保留原連線。",
    ],
    [
      "Feishu did not grant the requested permissions. The existing connection was kept.",
      "飞书未授予所需权限。已保留原连接。",
      "飛書未授予所需權限。已保留原連線。",
    ],
    [
      "Feishu storage quota requires params.quota_detail_id (current user ID).",
      "查询飞书存储配额时，请将 params.quota_detail_id 设为当前用户 ID。",
      "查詢飛書儲存配額時，請將 params.quota_detail_id 設為目前的使用者 ID。",
    ],
    [
      "Integration permission denied. Check application permissions and resource access.",
      "集成访问被拒绝，请检查应用权限和资源访问权限。",
      "整合存取遭拒，請檢查應用程式權限和資源存取權限。",
    ],
    [
      "The integration rejected the request parameters. Check the operation schema.",
      "集成服务拒绝了请求参数，请核对操作的参数要求。",
      "整合服務拒絕了請求參數，請核對操作的參數要求。",
    ],
    [
      "Integration rate limit reached. Try again later.",
      "集成调用过于频繁，请稍后重试。",
      "整合呼叫過於頻繁，請稍後再試。",
    ],
    [
      "Tencent Meeting CLI call quota exhausted. Do not retry until quota is available. (code 500246)",
      "腾讯会议 CLI 调用次数已达上限，请在额度恢复后重试。（错误码 500246）",
      "騰訊會議 CLI 呼叫次數已達上限，請在額度恢復後重試。（錯誤碼 500246）",
    ],
    [
      "The integration returned an invalid response.",
      "集成服务返回的响应无效。",
      "整合服務傳回的回應無效。",
    ],
    [
      "Integration output exceeds 2 MiB. Narrow the search or select a subfolder.",
      "集成结果超过 2 MiB，请缩小搜索范围或选择子文件夹。",
      "整合結果超過 2 MiB，請縮小搜尋範圍或選擇子資料夾。",
    ],
    [
      "The integration platform rejected the request.",
      "集成平台拒绝了请求。",
      "整合平台拒絕了請求。",
    ],
    [
      "The integration CLI could not start. Update tools and check the sandbox.",
      "集成 CLI 启动失败，请更新工具并检查沙箱。",
      "整合 CLI 啟動失敗，請更新工具並檢查沙箱。",
    ],
    [
      "The integration sandbox did not return a result.",
      "集成沙箱未返回结果。",
      "整合沙箱未傳回結果。",
    ],
  ])("localizes integration diagnostics: %s", (message, zhHans, zhHant) => {
    const error = new Error(message)
    expect(getErrorMessage(error, tFor("zh-Hans"))).toBe(zhHans)
    expect(getErrorMessage(error, tFor("zh-Hant"))).toBe(zhHant)
    expect(getErrorMessage(error, tFor("en"))).toBe(message)
  })

  test("keeps the integration error code when localizing a known failure", () => {
    const error = new Error(
      "The integration platform rejected the request. (code 99991672)"
    )
    expect(getErrorMessage(error, tFor("zh-Hans"))).toBe(
      "集成平台拒绝了请求。（错误码 99991672）"
    )
    expect(getErrorMessage(error, tFor("zh-Hant"))).toBe(
      "整合平台拒絕了請求。（錯誤碼 99991672）"
    )
    expect(getErrorMessage(error, tFor("en"))).toBe(error.message)
  })

  test.each([
    "Integration CLI execution failed. (code 0)",
    "Integration CLI execution failed. (code 012)",
    "Integration CLI execution failed. (code 1234567890)",
    "Integration CLI execution failed. (code hidden)",
    "Integration CLI execution failed. (code 403) extra",
    "Unknown error. (code 403)",
    "Model not found. (code 403)",
  ])("does not localize a malformed integration diagnostic: %s", (message) => {
    expect(getErrorMessage(new Error(message), tFor("zh-Hans"))).toBe("请求失败")
  })

  test.each([
    [
      "Personal integrations do not support webhooks.",
      "使用个人集成的 Agent 不支持 Webhook，请改用定时触发。",
      "使用個人整合的 Agent 不支援 Webhook，請改用定時觸發。",
      "Agents with personal integrations cannot use webhooks. Choose a scheduled trigger.",
    ],
    [
      "Republish the Agent and authorize your personal integrations.",
      "请重新发布 Agent，并在对话中授权个人集成。",
      "請重新發布 Agent，並在對話中授權個人整合。",
      "Republish the Agent and authorize your personal integrations in chat.",
    ],
    [
      "Personal integrations cannot be granted by a Skill.",
      "Skill 无法授权个人集成，请在 Agent 设置中选择集成。",
      "Skill 無法授權個人整合，請在 Agent 設定中選擇整合。",
      "Skills cannot grant access to personal integrations. Select integrations in Agent settings.",
    ],
    [
      "Authorize the required integrations in the published Agent chat before scheduling.",
      "请先在已发布的 Agent 对话中授权任务所需的个人集成。",
      "請先在已發布的 Agent 對話中授權任務所需的個人整合。",
      "Authorize the integrations this task needs in the published Agent chat before scheduling.",
    ],
    [
      "Only the task owner can authorize this integration.",
      "仅任务发起人可以授权此集成。",
      "僅任務發起人可以授權此整合。",
      "Only the task owner can authorize this integration.",
    ],
    [
      "Invalid Agent integration operations.",
      "集成操作无效，请在 Agent 设置中重新选择。",
      "整合操作無效，請在 Agent 設定中重新選擇。",
      "Invalid integration operations. Select them again in Agent settings.",
    ],
    [
      "OpenSandbox is required to install and run integration CLIs.",
      "安装、更新和运行集成需要 OpenSandbox，请联系管理员启用。",
      "安裝、更新和執行整合需要 OpenSandbox，請聯絡管理員啟用。",
      "Ask your administrator to enable OpenSandbox to install, update, and run integrations.",
    ],
    [
      "Integration CLI installation failed. Check the sandbox image and network configuration.",
      "集成 CLI 安装失败，请检查沙箱镜像和网络配置。",
      "整合 CLI 安裝失敗，請檢查沙箱映像檔和網路設定。",
      "Integration CLI installation failed. Check the sandbox image and network configuration.",
    ],
    [
      "Could not start the integration installer. Check OpenSandbox and the execution image.",
      "集成安装程序启动失败，请检查 OpenSandbox 和执行镜像。",
      "整合安裝程式啟動失敗，請檢查 OpenSandbox 和執行映像檔。",
      "Could not start the integration installer. Check OpenSandbox and the execution image.",
    ],
    [
      "The sandbox network policy blocks the integration download.",
      "沙箱网络策略已阻止下载集成 CLI，请联系管理员。",
      "沙箱網路原則已阻擋下載整合 CLI，請聯絡管理員。",
      "The sandbox network policy blocks the integration download. Contact your administrator.",
    ],
    [
      "Could not download the integration CLI. Check sandbox connectivity and retry.",
      "集成 CLI 下载失败，请检查沙箱网络连接后重试。",
      "整合 CLI 下載失敗，請檢查沙箱網路連線後再試。",
      "Could not download the integration CLI. Check sandbox connectivity and retry.",
    ],
    [
      "Integration CLI verification failed. Check the package and execution image.",
      "集成 CLI 校验失败，请检查安装包和执行镜像。",
      "整合 CLI 驗證失敗，請檢查安裝套件和執行映像檔。",
      "Integration CLI verification failed. Check the package and execution image.",
    ],
    [
      "Could not read or save the integration CLI cache. Check shared storage.",
      "无法读写集成 CLI 缓存，请检查共享存储。",
      "無法讀寫整合 CLI 快取，請檢查共用儲存空間。",
      "Could not read or save the integration CLI cache. Check shared storage.",
    ],
    [
      "Integration CLI is unavailable. Check the sandbox configuration and update tools.",
      "集成 CLI 不可用，请检查沙箱配置并更新工具。",
      "整合 CLI 無法使用，請檢查沙箱設定並更新工具。",
      "Integration CLI is unavailable. Check the sandbox configuration and update tools.",
    ],
    [
      "Integration CLI execution failed.",
      "集成 CLI 执行失败。",
      "整合 CLI 執行失敗。",
      "Integration CLI execution failed.",
    ],
    [
      "Integration CLI is busy. Please try again later.",
      "集成 CLI 正忙，请稍后重试。",
      "整合 CLI 忙碌中，請稍後再試。",
      "Integration CLI is busy. Please try again later.",
    ],
  ])("localizes integration CLI errors: %s", (message, zhHans, zhHant, en) => {
    const error = new ApiError(503, message)
    expect(getErrorMessage(error, tFor("zh-Hans"))).toBe(zhHans)
    expect(getErrorMessage(error, tFor("zh-Hant"))).toBe(zhHant)
    expect(getErrorMessage(error, tFor("en"))).toBe(en)
  })

  test.each([
    [
      "Finish connecting this account before continuing.",
      "请先完成账号授权再继续。",
      "請先完成帳號授權再繼續。",
      "Finish connecting this account before continuing.",
    ],
    [
      "Sync the integration tools before continuing.",
      "请先在集成页面更新工具，再继续任务。",
      "請先在整合頁面更新工具，再繼續任務。",
      "Update the tools on the Integrations page before continuing.",
    ],
    [
      "Selected integration tool is unavailable. Choose another one.",
      "所选集成工具不可用，请重新选择。",
      "所選整合工具無法使用，請重新選擇。",
      "The selected integration tool is unavailable. Choose another one.",
    ],
    [
      "No authorized integration tools are available.",
      "此集成没有已授权的可用工具。",
      "此整合沒有已授權的可用工具。",
      "No authorized tools are available for this integration.",
    ],
    [
      "The integration runtime changed. Start a new task.",
      "集成运行环境已变更，请重新发起任务。",
      "整合執行環境已變更，請重新發起任務。",
      "The integration runtime has changed. Start a new task.",
    ],
    [
      "Choose connect or cancel.",
      "请选择允许或跳过本次集成授权。",
      "請選擇允許或略過本次整合授權。",
      "Choose whether to allow or skip this integration.",
    ],
  ])("localizes integration consent errors: %s", (message, zhHans, zhHant, en) => {
    const error = new ApiError(message === "Choose connect or cancel." ? 422 : 409, message)
    expect(getErrorMessage(error, tFor("zh-Hans"))).toBe(zhHans)
    expect(getErrorMessage(error, tFor("zh-Hant"))).toBe(zhHant)
    expect(getErrorMessage(error, tFor("en"))).toBe(en)
  })

  test.each([
    ["zh-Hans", "当前访问地址不可用于授权，请从 NexaFlow 网站重新登录。"],
    ["zh-Hant", "目前的存取網址無法用於授權，請從 NexaFlow 網站重新登入。"],
    [
      "en",
      "This address cannot be used for authorization. Sign in again from the NexaFlow website.",
    ],
  ] as const)(
    "localizes browser OAuth origin errors in %s",
    (language, expected) => {
      expect(
        getErrorMessage(
          new ApiError(400, "Integration authorization origin is not allowed."),
          tFor(language)
        )
      ).toBe(expected)
    }
  )
  test.each([
    "Tool is not available for binding.",
    "Tool version is not available for binding.",
  ])("localizes tool binding failures: %s", (message) => {
    const error = new ApiError(422, message)
    expect(getErrorMessage(error, tFor("zh-Hans"))).toBe(
      "工具不可用，请刷新工具列表后重新选择"
    )
    expect(getErrorMessage(error, tFor("zh-Hant"))).toBe(
      "工具不可用，請重新整理工具清單後重新選擇"
    )
    expect(getErrorMessage(error, tFor("en"))).toBe(
      "Tool is unavailable. Refresh the tool list and select it again."
    )
  })
  test("localizes workspace token admission failures", () => {
    const error = new Error("Workspace monthly token quota exceeded.")
    expect(getErrorMessage(error, tFor("zh-Hans"))).toContain("额度不足")
    expect(getErrorMessage(error, tFor("zh-Hant"))).toContain("額度不足")
    expect(getErrorMessage(error, tFor("en"))).toContain("token quota")
  })
  test("localizes upload errors and identifies fields in server validation errors", () => {
    expect(
      getErrorMessage(new ApiError(422, "Document is empty."), tFor("zh-Hans"))
    ).toContain("0 字节")
    expect(
      getErrorMessage(
        new ApiError(422, "validation", [
          {
            loc: ["body", "name"],
            msg: "String should have at most 120 characters",
          },
          {
            loc: ["body", "similarity"],
            msg: "Input should be less than or equal to 1",
          },
        ]),
        tFor("zh-Hans")
      )
    ).toBe("名称：最多输入 120 个字符\n相似度：数值必须小于或等于 1")
  })
  test.each([
    ["zh-Hans", "模型回答被截断，请重试。"],
    ["zh-Hant", "模型回答遭到截斷，請重試。"],
    ["en", "The model response was truncated. Please retry."],
  ] as const)("localizes truncation errors in %s", (language, expected) => {
    expect(
      getErrorMessage(
        new Error("Agent response was truncated."),
        tFor(language)
      )
    ).toBe(expected)
    expect(
      getErrorMessage(
        new ApiError(502, "Agent response was truncated."),
        tFor(language)
      )
    ).toBe(expected)
  })

  test.each([
    [
      "Agent name already exists.",
      "应用名称已存在",
      "應用名稱已存在",
      "App name already exists",
    ],
    [
      "Agent Skill name already exists.",
      "技能名称已存在",
      "技能名稱已存在",
      "Skill name already exists",
    ],
    [
      "Folder name already exists.",
      "文件夹名称已存在",
      "資料夾名稱已存在",
      "Folder name already exists",
    ],
    [
      "Model name already exists.",
      "模型名称已存在",
      "模型名稱已存在",
      "Model name already exists",
    ],
    [
      "Model already exists.",
      "模型已存在",
      "模型已存在",
      "Model already exists",
    ],
    [
      "MCP server name already exists.",
      "MCP 服务名称已存在",
      "MCP 服務名稱已存在",
      "MCP server name already exists",
    ],
    [
      "Knowledge base name already exists.",
      "知识库名称已存在",
      "知識庫名稱已存在",
      "Knowledge base name already exists",
    ],
    ["Team already exists.", "团队已存在", "團隊已存在", "Team already exists"],
    [
      "Workspace already exists.",
      "工作空间已存在",
      "工作空間已存在",
      "Workspace already exists",
    ],
    [
      "Username or email already exists.",
      "用户名或邮箱已存在",
      "使用者名稱或信箱已存在",
      "Username or email already exists",
    ],
    [
      "Team member already exists.",
      "该成员已在团队中",
      "該成員已在團隊中",
      "This member is already in the team",
    ],
    [
      "Workspace member already exists.",
      "该成员已在工作空间中",
      "該成員已在工作空間中",
      "This member is already in the workspace",
    ],
  ])(
    "localizes %s in all supported languages",
    (message, zhHans, zhHant, en) => {
      const error = new ApiError(409, message)
      expect(getErrorMessage(error, tFor("zh-Hans"))).toBe(zhHans)
      expect(getErrorMessage(error, tFor("zh-Hant"))).toBe(zhHant)
      expect(getErrorMessage(error, tFor("en"))).toBe(en)
    }
  )

  test("uses localized fallbacks for unknown provider errors and preserves English diagnostics", () => {
    const message = "Custom provider error: quota exhausted"
    for (const language of ["zh-Hans", "zh-Hant"] as const) {
      expect(getErrorMessage(new ApiError(502, message), tFor(language))).toBe(
        translate(language, "服务暂时不可用，请稍后重试")
      )
      expect(getErrorMessage(new Error(message), tFor(language))).toBe(
        translate(language, "请求失败")
      )
    }
    expect(getErrorMessage(new ApiError(502, message), tFor("en"))).toBe(
      message
    )
    expect(getErrorMessage(new Error(message), tFor("en"))).toBe(message)
  })

  test.each([
    [400, "输入参数无效，请检查后重试"],
    [408, "请求超时，请稍后重试"],
    [409, "操作冲突，请刷新后重试"],
    [413, "请求内容超过大小限制，请缩小后重试"],
    [422, "输入参数无效，请检查后重试"],
    [429, "请求过于频繁，请稍后重试"],
    [500, "服务暂时不可用，请稍后重试"],
    [504, "请求超时，请稍后重试"],
  ] as const)("localizes unknown HTTP %s failures", (status, key) => {
    for (const language of ["zh-Hans", "zh-Hant"] as const) {
      expect(
        getErrorMessage(
          new ApiError(status, "Unexpected failure"),
          tFor(language)
        )
      ).toBe(translate(language, key))
    }
  })

  test("localizes unmapped validation errors without leaking English field names", () => {
    const error = new ApiError(422, "validation", [
      { loc: ["body", "password"], msg: "Input should be a valid string" },
      {
        loc: ["body", "custom_field"],
        msg: "Input should be 'active' or 'disabled'",
      },
    ])
    expect(getErrorMessage(error, tFor("zh-Hans"))).toBe(
      "密码：请输入有效的文本\n输入参数：输入参数无效，请检查后重试"
    )
    expect(getErrorMessage(error, tFor("zh-Hant"))).toBe(
      "密碼：請輸入有效的文字\n輸入參數：輸入參數無效，請檢查後重試"
    )
  })

  test("translates source-language errors and keeps already localized details", () => {
    expect(getErrorMessage(new Error("请求失败"), tFor("zh-Hant"))).toBe(
      "請求失敗"
    )
    expect(
      getErrorMessage(new Error("已超出当前账号的使用额度"), tFor("zh-Hans"))
    ).toBe("已超出当前账号的使用额度")
    expect(getErrorMessage(new Error("Copy failed"), tFor("zh-Hans"))).toBe(
      "复制失败"
    )
    expect(getErrorMessage(new Error(""), tFor("zh-Hant"))).toBe("請求失敗")
    expect(
      getErrorMessage(
        new Error("Provider request failed for 法律.pdf"),
        tFor("zh-Hans")
      )
    ).toBe("请求失败")
    expect(
      getErrorMessage(
        new Error("Value error, unexpected provider failure"),
        tFor("en")
      )
    ).toBe("Value error, unexpected provider failure")
  })

  test.each(["constructor", "__proto__"])(
    "handles unknown error keys safely: %s",
    (message) => {
      expect(getErrorMessage(new Error(message), tFor("zh-Hans"))).toBe(
        "请求失败"
      )
      expect(
        getErrorMessage(
          new ApiError(422, message, [
            { loc: ["body", message], msg: message },
          ]),
          tFor("zh-Hans")
        )
      ).toBe("输入参数：输入参数无效，请检查后重试")
    }
  )

  test.each([
    ["Current password is invalid.", "当前密码错误"],
    ["Too many login attempts.", "登录尝试过于频繁，请稍后重试"],
    ["Agent run timed out.", "Agent 回答超时"],
    [
      "This conversation already has an active run.",
      "此对话已有任务运行中，请稍后重试",
    ],
    [
      "Knowledge base has no indexed chunks.",
      "知识库暂无已索引的内容，请先完成索引",
    ],
    ["Model is in use.", "模型正在使用中，无法删除"],
    [
      "Cannot change the type of a model in use.",
      "应用正在使用此模型。请保留原类型，可以更换基础模型或密钥。",
    ],
    ["MCP source is unavailable.", "MCP 服务不可用，请检查配置后重试"],
  ] as const)(
    "preserves an actionable translation for %s",
    (message, expected) => {
      expect(getErrorMessage(new Error(message), tFor("zh-Hans"))).toBe(
        expected
      )
    }
  )

  test.each([
    [
      "Uncertain tool calls cannot be retried through approval; verify the external state and reject the retry to continue.",
      "此调用可能已执行，无法通过批准操作重试。请核对结果后选择“不重试并继续”。",
      "此呼叫可能已執行，無法透過批准操作重試。請核對結果後選擇「不重試並繼續」。",
      "This call may already have executed and cannot be retried through approval. Check the result, then select “Continue without retrying”.",
    ],
    [
      "MCP tool tavily_research timed out. Tool outcome is uncertain. Check the external service before retrying.",
      "工具 tavily_research 调用超时，可能已在外部服务执行。请先核对结果再重试。",
      "工具 tavily_research 呼叫逾時，可能已在外部服務執行。請先核對結果再重試。",
      "The call to tavily_research timed out and may have run. Check the external service before retrying.",
    ],
    [
      "MCP tool lookup timed out.",
      "工具 lookup 调用超时。",
      "工具 lookup 呼叫逾時。",
      "The call to lookup timed out.",
    ],
    [
      "Tool invocation deadline expired.",
      "工具执行已超时，请先核对外部服务的结果。",
      "工具執行已逾時，請先核對外部服務的結果。",
      "The tool call timed out. Check the result in the external service first.",
    ],
    [
      "Waiting for execution resources timed out.",
      "任务排队等待已超时",
      "任務排隊等待已逾時",
      "The task queue wait timed out.",
    ],
    [
      "Agent run timed out waiting for approval or input.",
      "等待审批或回答超时，本次任务已结束。",
      "等待審批或回答逾時，本次任務已結束。",
      "The run ended because it timed out waiting for approval or input.",
    ],
    ...[
      "Tool outcome is uncertain. Check the external service before retrying.",
      "Tool invocation outcome is uncertain after worker recovery.",
      "Tool invocation outcome is uncertain after dispatch.",
    ].map((message) => [
      message,
      "工具执行结果无法确认，请先核对外部服务的结果。",
      "工具執行結果無法確認，請先核對外部服務的結果。",
      "The tool outcome could not be confirmed. Check the result in the external service first.",
    ]),
  ])("localizes tool outcomes and timeouts: %s", (message, hans, hant, en) => {
    for (const [language, expected] of [
      ["zh-Hans", hans],
      ["zh-Hant", hant],
      ["en", en],
    ] as const) {
      expect(getErrorMessage(new ApiError(409, message), tFor(language))).toBe(
        expected
      )
      expect(getErrorMessage(new Error(message), tFor(language))).toBe(expected)
    }
  })

  test.each([
    [
      "OpenSandbox is not configured; local execution is disabled.",
      "代码执行沙箱未启用，当前环境不支持命令或脚本执行",
      "程式碼執行沙箱未啟用，目前環境不支援命令或指令碼執行",
      "Code execution sandbox is not enabled in this environment.",
    ],
    [
      "OpenSandbox execution is unavailable or failed.",
      "代码执行沙箱暂时不可用，请稍后重试",
      "程式碼執行沙箱暫時無法使用，請稍後重試",
      "Code execution sandbox is temporarily unavailable. Please retry later.",
    ],
    [
      "Code sandbox is unavailable.",
      "代码执行沙箱暂时不可用，请稍后重试",
      "程式碼執行沙箱暫時無法使用，請稍後重試",
      "Code execution sandbox is temporarily unavailable. Please retry later.",
    ],
    [
      "Execution deadline expired before dispatch.",
      "代码执行等待超时，尚未开始执行，请稍后重试",
      "程式碼執行等待逾時，尚未開始執行，請稍後重試",
      "Execution timed out before dispatch. Please retry.",
    ],
    [
      "Execution image or network profile changed after run creation.",
      "执行环境配置已变更，请重新发起任务",
      "執行環境設定已變更，請重新發起任務",
      "Execution environment configuration changed. Please start a new run.",
    ],
    [
      "Previous sandbox creation could not be confirmed. Execution is unavailable for this Run; continue with other tools.",
      "上次沙箱创建结果未确认，本次运行暂不可执行代码，可继续使用其他工具",
      "上次沙箱建立結果未確認，本次執行暫時無法執行程式碼，可繼續使用其他工具",
      "Previous sandbox creation could not be confirmed. Code execution is unavailable for this run; continue with other tools.",
    ],
  ] as const)(
    "localizes sandbox availability and profile errors: %s",
    (message, hans, hant, en) => {
      for (const [language, expected] of [
        ["zh-Hans", hans],
        ["zh-Hant", hant],
        ["en", en],
      ] as const) {
        expect(getErrorMessage(new ApiError(409, message), tFor(language))).toBe(
          expected
        )
        expect(getErrorMessage(new Error(message), tFor(language))).toBe(expected)
      }
    }
  )
})
