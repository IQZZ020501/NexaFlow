import { ApiError } from "@/lib/api-client"
import { zhHans, type TFunction, type TranslationKey } from "@/i18n"

const INTEGRATION_ERROR_LABEL_KEYS: Record<string, TranslationKey> = {
  "Weixin service unavailable.": "微信服务暂时不可用，请检查网络后重试。",
  "Weixin authorization expired.": "二维码已失效，请重新获取。",
  "Weixin already connected.": "微信已绑定，请先断开原有连接。",
  "Weixin connection blocked.": "网络策略禁止连接微信，请联系管理员。",
  "Invalid Weixin PIN.": "请输入微信显示的数字验证码。",
  "Mailbox authentication failed.": "邮箱认证失败，请检查授权码并重新绑定。",
  "Mailbox request rejected.": "邮箱服务器拒绝了请求。",
  "Mailbox operation failed.": "邮箱操作失败，请检查服务器连接和授权。",
  "Specify the drafts folder.": "请指定草稿箱文件夹。",
  "Mailbox changed. List messages again.":
    "邮箱内容已变更，请重新获取邮件列表。",
  "Mailbox server rejected the email.": "邮箱服务器拒绝发送该邮件。",
  "Mailbox message not found.": "未找到该邮件。",
  "Mailbox server does not support MOVE.": "该邮箱服务器不支持移动邮件。",
  "Unsupported mailbox operation.": "不支持该邮箱操作。",
  "Invalid mailbox address.": "邮箱地址无效。",
  "Mailbox message has too many parts.": "邮件包含过多内容片段，无法处理。",
  "Mailbox message exceeds the size limit.": "邮件大小超出限制。",
  "Mailbox attachment exceeds the size limit.": "邮件附件大小超出限制。",
  "Mailbox attachment not found.": "未找到该邮件附件。",
  "Mailbox attachment is unavailable or too large.":
    "邮件附件不可用或超出大小限制。",
  "Mailbox attachment is invalid or too large.":
    "邮件附件无效或超出大小限制。",
  "Reply recipient does not match the message.":
    "收件人与原邮件的回复地址不一致。",
  "Invalid mailbox subject.": "邮件主题无效。",
  "Mailbox attachments exceed the size limit.": "邮件附件总大小超出限制。",
  "Mailbox verification failed.":
    "邮箱验证失败，请检查邮箱地址、授权码和服务器设置。",
  "Mailbox IMAP authentication failed.":
    "收件服务（IMAP）认证失败，请检查是否已开启 IMAP 并核对邮箱授权码。",
  "Mailbox SMTP authentication failed.":
    "发件服务（SMTP）认证失败，请检查是否已开启 SMTP 并核对邮箱授权码。",
  "Mailbox connection failed.":
    "无法连接邮箱服务器，请检查服务器地址、端口和网络。",
  "Mailbox verification timed out.": "邮箱验证超时，请检查网络后重试。",
  "Mailbox TLS verification failed.":
    "邮箱服务器的 TLS 证书验证失败，请核对服务器地址或联系管理员。",
  "Mailbox server is not allowed.":
    "不允许连接该邮箱服务器，请检查主机名或联系管理员。",
  "Invalid mailbox settings.": "邮箱设置无效，请检查后重试。",
  "Mailbox access requires the account owner.": "仅限邮箱绑定者本人使用。",
  "Mailbox connection has changed.": "邮箱连接已变更，请重新授权并发起新任务。",
  "Personal mailbox automations do not support webhooks.":
    "个人邮箱自动化不支持 Webhook 触发。",
  "Personal integrations do not support webhooks.":
    "使用个人集成的 Agent 不支持 Webhook，请改用定时触发。",
  "Republish the Agent and authorize your personal integrations.":
    "请重新发布 Agent，并在对话中授权个人集成。",
  "Personal integrations cannot be granted by a Skill.":
    "Skill 无法授权个人集成，请在 Agent 设置中选择集成。",
  "Authorize the required integrations in the published Agent chat before scheduling.":
    "请先在已发布的 Agent 对话中授权任务所需的个人集成。",
  "Only the task owner can authorize this integration.":
    "仅任务发起人可以授权此集成。",
  "Integration authorization request is no longer valid. Start a new task.":
    "集成授权请求已失效，请重新发起任务。",
  "Invalid integration scope for this task.":
    "所选集成工具不在本次任务的授权范围内，请重新选择。",
  "Invalid integration grant for this task.":
    "集成授权已失效，请重新发起任务并授权。",
  "Missing integration consent for this task.":
    "本次任务缺少集成授权，请重新发起任务并授权。",
  "Could not request integration access.":
    "无法发起集成授权，请检查所选集成后重新发起任务。",
  "Selected integration tool is unavailable. Choose another one.":
    "所选集成工具不可用，请重新选择。",
  "Invalid Agent integration operations.":
    "集成操作无效，请在 Agent 设置中重新选择。",
  "Personal mailbox automations cannot switch versions.":
    "个人邮箱自动化不能更换快照，请重新创建自动化。",
  "Mailbox agents are private and cannot be published.":
    "绑定个人邮箱的 Agent 只能私有发布。",
  "Mailbox agents can only be published privately.":
    "绑定个人邮箱的 Agent 只能私有发布。",
  "Publication scope requires publishing the agent.":
    "请在发布 Agent 时设置发布范围。",
  "Private agents do not support external access.":
    "私有 Agent 不支持外部访问。",
  "Private Agent automations do not support webhooks.":
    "私有 Agent 仅可由本人设置定时任务，不支持 Webhook。",
  "Feishu user permission is missing. Ask the integration owner to reauthorize Feishu under Tools > Integrations.":
    "飞书用户授权不足，请联系集成所有者在「工具 → 集成」中重新授权飞书。",
  "The Feishu app lacks the required permission. Contact the app administrator.":
    "飞书应用权限不足，请联系应用管理员。",
  "Integration CLI execution failed.": "集成 CLI 执行失败。",
  "Integration service could not be reached.":
    "暂时无法连接集成服务，请稍后重试。",
  "Integration authorization expired. Please install again.":
    "集成授权已过期，请重新认证。",
  "Integration operation timed out.": "集成操作超时，请核对平台结果后再重试。",
  "Feishu storage quota requires params.quota_detail_id (current user ID).":
    "查询飞书存储配额时，请将 params.quota_detail_id 设为当前用户 ID。",
  "Integration permission denied. Check application permissions and resource access.":
    "集成访问被拒绝，请检查应用权限和资源访问权限。",
  "The integration rejected the request parameters. Check the operation schema.":
    "集成服务拒绝了请求参数，请核对操作的参数要求。",
  "Integration rate limit reached. Try again later.":
    "集成调用过于频繁，请稍后重试。",
  "Tencent Meeting CLI call quota exhausted. Do not retry until quota is available.":
    "腾讯会议 CLI 调用次数已达上限，请在额度恢复后重试。",
  "The integration returned an invalid response.": "集成服务返回的响应无效。",
  "Integration output exceeds 2 MiB. Narrow the search or select a subfolder.":
    "集成结果超过 2 MiB，请缩小搜索范围或选择子文件夹。",
  "The integration platform rejected the request.": "集成平台拒绝了请求。",
  "The integration CLI could not start. Update tools and check the sandbox.":
    "集成 CLI 启动失败，请更新工具并检查沙箱。",
  "The integration sandbox did not return a result.": "集成沙箱未返回结果。",
}

const API_ERROR_LABEL_KEYS: Record<string, TranslationKey> = {
  ...INTEGRATION_ERROR_LABEL_KEYS,
  "Referenced conversation is unavailable.": "引用的对话不可用，请重新选择或移除引用。",
  "Selected knowledge base is unavailable.": "所选知识库不可用，请重新选择。",
  "Expanded Agent instructions are too long.": "提示词替换变量后过长，请缩短内容。",
  "This model provider does not support reasoning effort.": "此模型提供商不支持推理强度。",
  "This model does not support a temperature override.": "此模型不支持调整温度。",
  "Web search is not configured.": "尚未配置联网搜索，请联系管理员设置 SearXNG。",
  "Enter a web search query.": "请输入搜索关键词。",
  "Web search timed out.": "联网搜索超时。",
  "Web search is unavailable.": "联网搜索暂时不可用。",
  "No external task was created. For scheduled work use create_automation. If unavailable or declined, explain that scheduling did not succeed. Ask before creating a separate reminder.":
    "未写入第三方应用。定时执行请使用平台自动化，创建待办或日程需要明确指定。",
  "This Feishu bot is already bound.": "此飞书机器人已绑定，请先解除原绑定。",
  "Published agent not found.": "此 Agent 未发布或不可访问。",
  "Use the originally connected Feishu account. The existing connection was kept.":
    "请使用原先连接的飞书账号。已保留原连接。",
  "Feishu did not grant the requested permissions. The existing connection was kept.":
    "飞书未授予所需权限。已保留原连接。",
  "Run queue is full. Please try again later.": "任务排队已满，请稍后重试",
  "Workspace run queue is full. Please try again later.":
    "工作空间任务排队已满，请稍后重试",
  "Run queue wait deadline exceeded.": "任务排队等待已超时",
  "Automation is paused; resume it before manual execution.":
    "自动化已暂停，请恢复后再执行",
  "Automation not found.": "资源不存在或无权访问",
  "Agent access denied.": "你没有此 Agent 的查看权限",
  "The user declined this operation. Do not retry.": "已拒绝",
  "This automation changed after review. Refresh the list and request new approval.":
    "自动化已变更，请重新确认",
  "The scheduled time has passed. Request a new future time.":
    "自动化执行时间已过，请重新设置",
  "Invalid automation arguments. Check required fields and types.":
    "输入参数无效，请检查后重试",
  "Invalid automation request.": "输入参数无效，请检查后重试",
  "Invalid automation schedule.": "请设置正确的执行时间",
  "Supply one complete schedule or change the name or prompt.":
    "请设置正确的执行时间",
  "Edit webhook configuration on the automation details page.":
    "请在自动化详情页修改配置",
  "Edit structured input on the automation details page.":
    "请在自动化详情页修改配置",
  "An active execution is already running for this automation.":
    "该自动化已有未完成的任务",
  "Skipped because a previous run is still active.":
    "上一次任务尚未结束，本次已跳过",
  "Cancelled before run creation.": "任务在开始执行前已取消",
  "Completed one-time automation cannot be resumed without rescheduling.":
    "单次任务已完成，请修改执行时间后再启用",
  "Target application must be published before binding an automation.":
    "请先发布目标应用",
  "Target application has been unpublished.": "目标应用已取消发布",
  "Target application is unavailable or disabled.": "目标应用不可用或已停用",
  "Application publisher is inactive.": "应用发布者已停用或不再可用",
  "Automation owner user is inactive or missing.":
    "自动化所属用户已停用或不存在",
  "Pinned agent publication version is missing.":
    "绑定的应用版本已不存在，请重新选择",
  "Pinned workflow published version is missing.":
    "绑定的应用版本已不存在，请重新选择",
  "Automation webhook pending queue is full.": "事件队列已满，请稍后重试",
  "Automation task input exceeds 4000 characters.":
    "任务输入超过4000字符，请缩短提示词或提取范围",
  "Text input mode requires 'text' or a webhook mapping rule.":
    "请填写任务提示词，或为 Webhook 配置提取路径或提示词模板。",
  "webhook_input_path must be a valid dotted key path.":
    "Webhook 提取路径最多 200 个字符，只能使用英文字母、数字、下划线、短横线和点，例如 data.payload。",
  "input_config.text must be at most 4000 characters.":
    "任务输入超过4000字符，请缩短提示词或提取范围",
  "webhook_prompt_template exceeds maximum length.":
    "任务输入超过4000字符，请缩短提示词或提取范围",
  "Published applications require workspace-shared models.":
    "发布应用需要使用工作空间共享模型",
  "Speech recognition model unavailable.": "语音模型不可用，请检查配置或权限。",
  "Agent model not found.": "所选模型不存在或当前用户无权使用",
  "Agent image model not found.": "所选模型不存在或当前用户无权使用",
  "Uncertain tool calls cannot be retried through approval; verify the external state and reject the retry to continue.":
    "此调用可能已执行，无法通过批准操作重试。请核对结果后选择“不重试并继续”。",
  "Tool definition changed.": "工具定义已变更，请重新打开设置。",
  "Tool access was revoked.": "工具授权已撤销，请联系应用负责人。",
  "Tool execution access was revoked.": "工具授权已撤销，请联系应用负责人。",
  "Tool policy changed.": "工具使用策略已变更，请重新检查工具设置。",
  "Tool access source is denied.": "工具策略不允许从当前入口调用该工具。",
  "Tool is disabled.": "工具已停用，请联系应用负责人。",
  "Tool is unavailable.": "工具不可用，请刷新工具列表后重新选择",
  "Tool cannot run in an Agent.": "此工具不支持在 Agent 中使用。",
  "This MCP tool is not eligible for read-only delegation.":
    "此 MCP 工具不符合子任务只读调用条件。",
  "Tool invocation deadline expired.":
    "工具执行已超时，请先核对外部服务的结果。",
  "Tool outcome is uncertain. Check the external service before retrying.":
    "工具执行结果无法确认，请先核对外部服务的结果。",
  "Tool invocation outcome is uncertain after worker recovery.":
    "工具执行结果无法确认，请先核对外部服务的结果。",
  "Tool invocation outcome is uncertain after dispatch.":
    "工具执行结果无法确认，请先核对外部服务的结果。",
  "Model not found.": "所选模型不存在或当前用户无权使用",
  "Member model endpoints must use public network addresses.":
    "成员接入的模型仅支持公网地址",
  "Member model parameters cannot override connection settings.":
    "模型参数不能覆盖连接设置",
  "Personal Bedrock models require explicit AWS credentials.":
    "个人Bedrock模型必须填写AWS访问凭据",
  "Personal Bedrock models require the official regional endpoint.":
    "个人Bedrock模型仅支持官方区域接口",
  "Invalid Bedrock region.": "Bedrock区域无效",
  "Invalid member model endpoint.": "模型连接地址无效",
  "Model management access denied.": "无权管理此模型",
  "Workspace admin required to create shared models.":
    "只有工作空间管理员可以创建共享模型",
  "Model visibility cannot be changed. Create a separate model instead.":
    "使用范围创建后不可更改，如需其他范围请重新接入。",
  "Invalid integration arguments.":
    "集成参数无效，请检查资源标识、时间和操作参数。",
  "Invalid integration resource identifier.":
    "集成参数无效，请检查资源标识、时间和操作参数。",
  "Invalid integration arguments. Inspect the operation schema before calling it.":
    "集成参数无效，请检查资源标识、时间和操作参数。",
  "Integration operation requires the matching read or write tool.":
    "集成参数无效，请检查资源标识、时间和操作参数。",
  "Integration tool definition changed. Update tools and select this integration again.":
    "请先在集成页面更新工具，再继续任务。",
  "OpenSandbox is required to install and run integration CLIs.":
    "安装、更新和运行集成需要 OpenSandbox，请联系管理员启用。",
  "Integration CLI installation failed. Check the sandbox image and network configuration.":
    "集成 CLI 安装失败，请检查沙箱镜像和网络配置。",
  "Could not start the integration installer. Check OpenSandbox and the execution image.":
    "集成安装程序启动失败，请检查 OpenSandbox 和执行镜像。",
  "The sandbox network policy blocks the integration download.":
    "沙箱网络策略已阻止下载集成 CLI，请联系管理员。",
  "Could not download the integration CLI. Check sandbox connectivity and retry.":
    "集成 CLI 下载失败，请检查沙箱网络连接后重试。",
  "Integration CLI verification failed. Check the package and execution image.":
    "集成 CLI 校验失败，请检查安装包和执行镜像。",
  "Could not read or save the integration CLI cache. Check shared storage.":
    "无法读写集成 CLI 缓存，请检查共享存储。",
  "Integration CLI is unavailable. Check the sandbox configuration and update tools.":
    "集成 CLI 不可用，请检查沙箱配置并更新工具。",
  "Integration CLI is busy. Please try again later.":
    "集成 CLI 正忙，请稍后重试。",
  "Finish connecting this account before continuing.":
    "请先完成账号授权再继续。",
  "Integration connection has changed. Confirm the account again.":
    "集成连接已变更，请重新确认账号。",
  "Sync the integration tools before continuing.":
    "请先在集成页面更新工具，再继续任务。",
  "No authorized integration tools are available.":
    "此集成没有已授权的可用工具。",
  "The integration runtime changed. Start a new task.":
    "集成运行环境已变更，请重新发起任务。",
  "Choose connect or cancel.":
    "请选择允许或跳过本次集成授权。",
  "Integration authorization origin is not allowed.":
    "当前访问地址不可用于授权，请从 NexaFlow 网站重新登录。",
  "Invalid integration operation arguments.":
    "集成参数无效，请检查资源标识、时间和操作参数。",
  "Configure the administrator-managed public site URL before connecting OAuth.":
    "请先由系统管理员配置公开站点地址。",
  "Integration not found.": "当前用户尚未安装此集成，请重新安装。",
  "This integration is already installed. Uninstall it before connecting another account.":
    "此集成已安装，请先卸载再连接其他账号。",
  "Integration authorization was cancelled. Please install again.":
    "授权已取消，请重新安装。",
  "Integration authorization failed. Please authorize again.":
    "平台授权失败，请重新安装。",
  "Integration returned invalid authorization data.":
    "平台返回的授权信息无效，请重新安装。",
  "Integration request failed. Check the account authorization and application permissions.":
    "平台请求失败，请检查账号授权和应用权限。",
  "Integration change could not be confirmed. Check the platform result before retrying.":
    "无法确认集成更改是否生效，请核对平台结果后再重试。",
  "Integration response was unavailable.": "暂时无法连接集成服务，请稍后重试。",
  "Integration authorization is invalid or expired. Please install again.":
    "集成授权无效或已过期，请重新安装。",
  "Integration authorization was already used. Please install again.":
    "此授权已使用，请重新安装。",
  "Personal integration connections cannot be shared.":
    "个人集成账号不能共享，请分别登录自己的账号。",
  "Integration is not installed for this user. Please install again.":
    "当前用户尚未安装此集成，请重新安装。",
  "Integration application changed. Please install again.":
    "集成应用配置已变更，请重新认证。",
  "Integration authorization changed. Please install again.":
    "集成授权无效或已过期，请重新安装。",
  "Memory not found.": "记忆不存在或不可访问",
  "Memory key already exists.": "已有相同主题的记忆，请编辑现有条目",
  "Memory limit reached.": "最多保存 100 条记忆，请先删除不再需要的条目",
  "Memory contains sensitive information.":
    "记忆中不能保存密码、密钥等敏感信息",
  "Interest topic already exists.": "兴趣主题已存在，请编辑现有主题",
  "Interest limit reached.": "兴趣主题已达上限，请先删除不再需要的主题",
  "Interest contains sensitive information.": "兴趣主题不能包含敏感信息",
  "Interest not found.": "兴趣主题不存在或不可访问",
  "Interest suggestion changed.": "该兴趣建议已变更，请在记忆中查看",
  "Invalid interest topic or keywords.": "请检查兴趣主题名称和关键词",
  "Chat project not found.": "项目不存在或不可访问",
  "Chat project is archived.": "项目已归档，请先恢复项目",
  "Chat project file not found.": "项目资料不存在或已移除",
  "Chat project already has a file with this path.":
    "项目中已有同名文件，请先重命名或移除旧文件",
  "Chat project files exceed their limits or contain invalid paths.":
    "项目资料超出限制或路径无效，请检查后重试",
  "Cannot move a conversation while it is running.":
    "对话运行中，请完成后再移动或解散项目",
  "Name cannot be empty.": "名称不能为空或仅包含空格",

  "Workspace monthly token quota exceeded.":
    "工作空间本月模型 Token 额度不足，请联系管理员",
  "Artifact workspace path is invalid.": "文件路径无效，请检查文件夹或压缩包",
  "Artifact filename is invalid.": "文件路径无效，请检查文件夹或压缩包",
  "Uploaded file path exceeds 255 characters.": "文件路径过长，最多 255 个字符",
  "Each conversation file must not exceed 5 MiB.": "单个文件不能超过 5 MiB",
  "Each project file must not exceed 5 MiB.": "单个文件不能超过 5 MiB",
  "Conversation files exceed 64 files or 64 MiB.":
    "每段对话最多保存 64 个文件、合计 64 MiB",
  "Project file count exceeds its limit.":
    "每段对话最多保存 64 个文件、合计 64 MiB",
  "Project files exceed 64 MiB.": "每段对话最多保存 64 个文件、合计 64 MiB",
  "Project paths cannot be both a file and a parent directory.":
    "上传路径不能同时是文件和文件夹",
  "Conversation file history exceeds 256 MiB; start a new conversation with the necessary files.":
    "对话文件历史已满，请新建对话并上传必要文件",
  "Upload at most 64 files per request.":
    "每段对话最多保存 64 个文件、合计 64 MiB",
  "Uploaded files contain duplicate paths.": "文件路径重复，请整理后重新上传",
  "ZIP archive is invalid or unsupported.":
    "压缩包无效或格式不支持，请使用 ZIP",
  "ZIP archive entry size is invalid.": "压缩包无效或格式不支持，请使用 ZIP",
  "ZIP archive contains links, special files or encrypted entries.":
    "ZIP 不支持链接、特殊文件或加密条目",
  "ZIP archive contains too many entries.": "ZIP 条目过多，请精简后重试",
  "No usable files were found in the upload.": "未找到可上传的文件",
  "Environments, dependency caches and Git metadata are not project files.":
    "文件夹中的依赖、缓存和 Git 数据不会导入",
  "Uploaded paths cannot be both a file and a directory.":
    "上传路径不能同时是文件和文件夹",
  "Agent upload is empty.": "文件为空（0 字节），请选择有内容的文件",
  "Agent upload could not be read.": "无法读取该文件。",
  "Enter a message or paste text.": "请输入问题或粘贴文本。",
  "Agent uploads are too large.": "文件超过大小限制，请缩小后重试",
  "Conversation upload exceeds its size limit.":
    "文件超过大小限制，请缩小后重试",
  "Document is empty.": "文件为空（0 字节），请选择有内容的文件",
  "Document is too large.": "文件超过大小限制，请缩小后重试",
  "Unsupported document type.": "不支持的文件格式",
  "Unsupported file type.": "不支持的文件格式",
  "Document format is not supported.": "不支持的文件格式",
  "Invalid name.": "名称不能为空或仅包含空格",
  "Knowledge model not found.": "检索模型不存在，请重新选择",
  "Knowledge model is disabled.": "检索模型已停用，请重新选择",
  "Embedding model is required.": "请先配置 Embedding 模型",
  "Knowledge model test request failed.":
    "检索模型测试失败，请检查连接配置后重试",
  "Agent Skill binding permission is no longer valid.":
    "绑定的技能授权已失效，请重新配置",
  "Skill execution access is no longer valid.":
    "绑定的技能授权已失效，请重新配置",
  "Knowledge model must be embedding.": "请选择 Embedding 类型的模型",
  "Knowledge model must be reranker.": "请选择 Rerank 类型的模型",
  "Document changed during edit.": "文档已变化，请刷新后再编辑",
  "Keep at least one chunk.": "至少保留一个分段",
  "Cannot merge these chunks.": "无法合并这些分段",
  "PDF scan recognition failed.": "扫描页识别失败，请检查视觉模型后重试",
  "Cannot read public knowledge page.": "网页读取失败，请检查网址、网页格式和大小。",
  "Chunk content is required.": "请填写分段内容",
  "Chunk contains linked images.": "此分段包含关联图片",
  "Invalid folder path.": "文件夹路径无效",
  "Folder not found.": "文件夹不存在",
  "Folder is not empty.": "文件夹非空，请先移出文档和子文件夹",
  "Invalid document selection.": "请选择有效的文档",
  "Target document already exists.": "目标知识库已有同名文档，已跳过",
  "Knowledge embedding models differ.": "向量模型已变化，请刷新后重新确认迁移",
  "Source vectors are incomplete.": "原文档向量不完整，请重新向量化后再迁移",
  "Document changed during move.": "文档或知识库已变化，请刷新后重试",
  "Replacement is not indexed yet.": "请先完成同名文档的替换",
  "Replacement target is unavailable.": "原文档已变更或正在处理，请刷新后重试",
  "Knowledge task is already running.": "知识库已有任务运行中，请完成后重试",
  "Agent Skill is disabled.": "技能已停用，请启用后重试",
  "A bound Agent Skill is disabled.": "绑定的技能已停用或已删除，请重新配置",
  "Disabled Agent Skills cannot be published.": "技能已停用，请启用后再发布",
  "Agent Skill version is not available for binding.":
    "技能版本不可用，请重新选择",
  "Tool is not available for binding.": "工具不可用，请刷新工具列表后重新选择",
  "Tool version is not available for binding.":
    "工具不可用，请刷新工具列表后重新选择",
  "Agent Skill publication conflicted.": "技能发布发生冲突，请刷新后重试",
  "Agent Skill publication is invalid.": "技能发布版本无效，请重新发布",
  "Agent Skill knowledge base is not active.":
    "技能引用的知识库未启用，请重新配置",
  "SMTP settings are not configured.": "尚未配置 SMTP",
  "SMTP test failed.": "SMTP 测试失败，请检查服务器、端口、加密方式和凭据",
  "SMTP host and sender address are required when enabled.":
    "启用 SMTP 时必须填写主机和发件人邮箱",
  "Invalid SMTP sender address.": "发件人邮箱格式无效",
  "Invalid SMTP recipient address.": "收件人邮箱格式无效",
  "Invalid public site URL.": "站点地址格式无效",
  "Public site URL is required when SMTP is enabled.":
    "启用 SMTP 时必须填写站点地址",
  "Email service is not configured.": "邮件服务尚未配置，请联系系统管理员",
  "Password reset is temporarily unavailable.":
    "密码重置暂时不可用，请稍后重试",
  "Too many password reset requests.": "密码重置请求过于频繁，请稍后重试",
  "Password reset link is invalid or expired.": "密码重置链接无效或已过期",
  "Invitation is invalid or expired.": "邀请链接无效或已过期",
  "String should have at least 20 characters": "输入内容过短，请检查后重试",
  "New password must be different.": "新密码不能与原密码相同",
  "Invalid application resource mapping.": "资源匹配无效，请重新选择目标资源。",
  "Invalid or damaged NexaFlow application file.":
    "应用文件无效或已损坏。",
  "This encrypted file must be re-exported from the original deployment.":
    "请在原部署环境中导入此旧版加密文件，再重新导出。",
  "Application file exceeds 8 MiB.": "应用文件不能超过 8 MiB。",
  "Agent name already exists.": "应用名称已存在",
  "Invalid Agent avatar.": "请选择有效的 PNG、JPG 或 WebP 静态图片，最多 1600 万像素。",
  "Agent avatar is too large.": "头像大小不能超过 2 MiB。",
  "Agent avatar upload expired.": "头像上传已失效，请重新上传。",
  "Agent avatar storage unavailable.": "暂时无法保存头像，请稍后重试。",
  "Agent avatar not found.": "无法加载头像，请重新上传。",
  "Agent file delivery incomplete.": "部分文件未交付，已生成的文件仍可下载。",
  "Agent file delivery failed.": "文件未生成，请重试。",
  "Agent response was truncated.": "模型回答被截断，请重试。",
  "Agent Skill name already exists.": "技能名称已存在",
  "Folder name already exists.": "文件夹名称已存在",
  "Model name already exists.": "模型名称已存在",
  "Model already exists.": "模型已存在",
  "MCP server name already exists.": "MCP 服务名称已存在",
  "Knowledge base name already exists.": "知识库名称已存在",
  "Team already exists.": "团队已存在",
  "Workspace already exists.": "工作空间已存在",
  "Username or email already exists.": "用户名或邮箱已存在",
  "Team member already exists.": "该成员已在团队中",
  "Workspace member already exists.": "该成员已在工作空间中",
  "Vision model is not configured for this workspace.":
    "视觉模型尚未配置，暂时不支持图片解析",
  "Model connection test timed out.": "模型连接测试超时，请检查供应商后重试",
  "Current password is invalid.": "当前密码错误",
  "Too many login attempts.": "登录尝试过于频繁，请稍后重试",
  "OIDC issuer and client ID are required.": "请填写 OIDC 签发方地址和客户端 ID。",
  "Issuer URL requires OIDC.": "仅 OIDC 连接可以设置签发方地址。",
  "Invalid OIDC issuer URL.": "请输入有效的 HTTP 或 HTTPS 签发方地址。",
  "OIDC discovery failed.": "无法获取 OIDC 配置。请核对 Issuer URL，并确认服务器可以访问身份源的各个端点。",
  "Re-enter the client secret for the new OIDC issuer or client ID.": "更改 Issuer 或 Client ID 会撤销此连接的会话，下次登录将创建新账号。请重新输入密钥。",
  "Client secret is required.": "请输入应用密钥",
  "Too many enterprise login attempts.": "登录尝试过于频繁，请稍后重试",
  "Login rate limiter is unavailable.": "登录服务暂时不可用，请稍后重试",
  "Enterprise login rate limiter is unavailable.":
    "登录服务暂时不可用，请稍后重试",
  "Enterprise login is not available.": "登录服务暂时不可用，请稍后重试",
  "Invalid username.": "用户名格式无效",
  "Invalid email.": "邮箱格式无效",
  "Current user cannot be deleted.": "不能删除当前账号",
  "Current user cannot be disabled.": "不能停用当前账号",
  "Current user cannot remove own global admin role.":
    "不能移除自己的系统管理员权限",
  "Workspace must keep at least one admin.":
    "工作空间必须至少保留一名有效管理员",
  "Workspace must keep at least one active admin.":
    "工作空间必须至少保留一名有效管理员",
  "Team must keep at least one admin.": "团队必须至少保留一名管理员",
  "Workspace is not active.": "工作空间已停用或不可用",
  "Workspace is inactive or unavailable.": "工作空间已停用或不可用",
  "Model test request failed.": "模型连接测试失败，请检查配置后重试",
  "Model is in use.": "模型正在使用中，无法删除",
  "Cannot change the type of a model in use.":
    "应用正在使用此模型。请保留原类型，可以更换基础模型或密钥。",
  "Agent model is disabled.": "所选模型已停用，请重新选择",
  "Agent image model is disabled.": "所选模型已停用，请重新选择",
  "Agent model must be an LLM.": "请选择对话类型的模型",
  "Agent image model must be an image model.": "请选择图像类型的模型",
  "Stored model credentials are invalid.": "模型凭据无效，请重新配置",
  "Model request parameters must be valid JSON.":
    "额外请求参数必须是有效的 JSON 对象。",
  "Model request parameter max_tokens must be a positive integer.":
    "模型参数 max_tokens 必须为正整数",
  "Invalid model provider.": "模型供应商或类型无效，请重新选择",
  "Invalid model provider type.": "模型供应商或类型无效，请重新选择",
  "Invalid provider type for provider.": "模型供应商或类型无效，请重新选择",
  "Unsupported provider.": "模型供应商或类型无效，请重新选择",
  "Model type is not supported by this provider.":
    "模型供应商或类型无效，请重新选择",
  "AWS access key ID and secret access key must be provided together.":
    "请同时填写 AWS 访问密钥 ID 和访问密钥",
  "AWS session token requires access key credentials.":
    "请同时填写 AWS 访问密钥 ID 和访问密钥",
  "Agent run timed out.": "Agent 回答超时",
  "Agent run timed out waiting for approval or input.":
    "等待审批或回答超时，本次任务已结束。",
  "Agent execution deadline exceeded.": "Agent 回答超时",
  "Agent model response timed out.": "Agent 回答超时",
  "Agent execution failed.": "Agent 回答失败",
  "Agent run failed.": "Agent 回答失败",
  "Agent model request failed.": "Agent 回答失败",
  "Model request failed.": "无法连接模型服务，请检查 API URL 和网络。",
  "Model response was invalid.": "模型响应格式不正确，请检查接口和模型类型。",
  "Agent model returned an invalid response message.":
    "模型响应格式不正确，请检查接口和模型类型。",
  "Agent model returned an invalid stream message.":
    "模型响应格式不正确，请检查接口和模型类型。",
  "Agent model returned invalid tool call identifiers.":
    "模型返回的工具调用标识缺失或重复，无法执行该调用。",
  "Model context window exceeded.": "对话内容超过模型上下文限制，请新建对话",
  "Context window settings are supported for LLMs only.": "只有语言模型可以设置上下文长度。",
  "Agent returned an empty response.": "Agent 未返回结果",
  "This conversation already has an active run.":
    "此对话已有任务运行中，请稍后重试",
  "This workflow conversation already has an active run.":
    "此对话已有任务运行中，请稍后重试",
  "Cannot delete a conversation while it is running.":
    "请先停止正在执行的任务，再进行删除",
  "Agent has an active run or Tool call.": "请先停止正在执行的任务，再进行删除",
  "This question is no longer awaiting an answer.": "该问题已结束，请查看最新消息",
  "Agent tool call is no longer awaiting approval.":
    "该工具调用已不再等待审批，请查看最新状态。",
  "Only the latest message can be edited.": "只能编辑最新一条消息。",
  "Edited message cannot be empty.": "编辑后的消息不能为空。",
  "Only a completed run can be regenerated.": "只能重新生成已成功完成的回答。",
  "Published agent version is no longer active.":
    "原发布版本已不可用，请刷新页面并重新发起任务。",
  "The source publication is no longer available.":
    "原发布版本已不可用，请刷新页面并重新发起任务。",
  "The source publication is no longer valid.":
    "原发布版本已不可用，请刷新页面并重新发起任务。",
  "Agent publication changed before the run was created.":
    "发布版本已变更，请刷新页面后重试。",
  "The source publication snapshot changed.":
    "发布版本已变更，请刷新页面后重试。",
  "Agent run is already finished.": "任务已结束，请发送新消息",
  "Agent run is already finished. Send a new session prompt.":
    "任务已结束，请发送新消息",
  "Workflow run is already finished.": "任务已结束，请发送新消息",
  "Agent turn limit reached.": "已达到最大对话轮数，请新建任务",
  "Queued session input exceeds the Agent turn budget.":
    "已达到任务轮数上限，追加消息未处理，请在新任务中重新发送。",
  "Agent tool call limit reached.": "已达到工具调用次数上限",
  "Subagent limit reached. Collect existing tasks with wait_agent.": "子任务数量已达上限",
  "Subagent queue is full. Continue without delegation.": "任务排队已满，请稍后重试",
  "Invalid delegation arguments. Check the tool schema.": "输入参数无效，请检查后重试",
  "Select only agent_ids returned by spawn_agent in this Run.": "子任务不可用",
  "Only a successful subtask can be continued. Use send_message for active work.":
    "只有成功完成的子任务才能追问",
  "Subtask is no longer active. Use followup_task only after success.":
    "子任务已结束，无法发送消息",
  "Subtask has no remaining time, turns or message capacity.":
    "子任务已达到时间、轮次或消息上限",
  "Insufficient budget to collect another task. Finish directly.": "剩余执行次数不足，无法分配子任务",
  "Workflow model tool call limit reached.": "已达到工具调用次数上限",
  "Agent context cannot fit the current interaction.":
    "当前模型的上下文空间不足，无法容纳 Agent 指令、工具和本次输入。请检查模型上下文长度或减少加载的工具。",
  "Agent tool declarations cannot fit the compaction input.":
    "当前模型的上下文空间不足，无法容纳 Agent 指令、工具和本次输入。请检查模型上下文长度或减少加载的工具。",
  "Agent compacted context exceeds the model window.":
    "当前模型的上下文空间不足，无法压缩对话。请缩短输入或检查模型上下文长度。",
  "Agent context cannot fit the compaction instructions.":
    "当前模型的上下文空间不足，无法压缩对话。请缩短输入或检查模型上下文长度。",
  "Agent context has no room for useful structured memory.":
    "当前模型的上下文空间不足，无法压缩对话。请缩短输入或检查模型上下文长度。",
  "Agent context memory cannot fit without discarding retained details.":
    "当前模型的上下文空间不足，无法压缩对话。请缩短输入或检查模型上下文长度。",
  "Agent model configuration changed after run creation.":
    "应用配置或授权已变更，请保存后重新运行",
  "Agent knowledge configuration changed after run creation.":
    "应用配置或授权已变更，请保存后重新运行",
  "Agent knowledge access changed after run creation.":
    "应用配置或授权已变更，请保存后重新运行",
  "Agent knowledge base access is no longer available.":
    "Agent 无法访问所需的知识库，请联系应用负责人检查授权。",
  "Tool binding changed; save the application again.":
    "应用配置或授权已变更，请保存后重新运行",
  "Agent is disabled.": "应用已停用，请启用后重试",
  "Workflow is disabled.": "应用已停用，请启用后重试",
  "Target application must be active.": "应用已停用，请启用后重试",
  "Disabled agents cannot be published.": "应用已停用，请启用后再发布",
  "Agent run rate limit exceeded.": "请求过于频繁，请稍后重试",
  "Workflow run rate limit exceeded.": "请求过于频繁，请稍后重试",
  "Agent run service is temporarily unavailable.":
    "执行资源暂时不可用，请稍后重试",
  "Workflow run service is temporarily unavailable.":
    "执行资源暂时不可用，请稍后重试",
  "Command runtime is busy.": "执行资源暂时不可用，请稍后重试",
  "File runtime is busy.": "执行资源暂时不可用，请稍后重试",
  "Skill runtime is busy.": "执行资源暂时不可用，请稍后重试",
  "MCP server host is busy.": "执行资源暂时不可用，请稍后重试",
  "Waiting for execution resources.": "执行资源暂时不可用，请稍后重试",
  "Waiting for execution resources timed out.": "任务排队等待已超时",
  "OpenSandbox is not configured; local execution is disabled.":
    "代码执行沙箱未启用，当前环境不支持命令或脚本执行",
  "OpenSandbox execution is unavailable or failed.":
    "代码执行沙箱暂时不可用，请稍后重试",
  "Code sandbox is unavailable.": "代码执行沙箱暂时不可用，请稍后重试",
  "Execution deadline expired before dispatch.":
    "代码执行等待超时，尚未开始执行，请稍后重试",
  "Execution image or network profile changed after run creation.":
    "执行环境配置已变更，请重新发起任务",
  "Previous sandbox creation could not be confirmed. Execution is unavailable for this Run; continue with other tools.":
    "上次沙箱创建结果未确认，本次运行暂不可执行代码，可继续使用其他工具",
  "Workspace daily run quota exceeded.":
    "工作空间今日运行额度已用完，请联系管理员",
  "Workflow draft changed; reload it before saving.":
    "工作流草稿已更新，请刷新后重试",
  "Workflow version must be republished before it can run.":
    "请先发布工作流的最新版本",
  "Workflow is not published.": "请先发布工作流的最新版本",
  "Workflow must be published before binding an automation.":
    "请先发布工作流的最新版本",
  "Workflow model is unavailable.": "所选模型不存在或当前用户无权使用",
  "Workflow reranker model is unavailable.": "所选模型不存在或当前用户无权使用",
  "The source Agent model is no longer available.":
    "所选模型不存在或当前用户无权使用",
  "Workflow Tool configuration is no longer executable.":
    "工作流工具配置已失效，请重新配置并发布",
  "A source Workflow Tool is no longer executable.":
    "工作流工具配置已失效，请重新配置并发布",
  "Workflow Tool snapshot is unavailable.":
    "工作流工具配置已失效，请重新配置并发布",
  "Workflow form was already submitted.": "表单已提交，请勿重复提交",
  "Workflow is not awaiting form input.": "表单状态已变更，请刷新后重试",
  "Workflow form node changed.": "表单状态已变更，请刷新后重试",
  "Workflow form node is unavailable.": "表单状态已变更，请刷新后重试",
  "Form contains unknown fields.": "表单包含无效字段，请检查后重试",
  "Workflow condition did not match a branch.":
    "条件未匹配任何分支，请检查工作流配置",
  "Workflow deadline exceeded.": "工作流运行超时。",
  "Workflow step limit exceeded.": "工作流已达到执行步骤上限。",
  "Workflow model token budget exceeded.": "工作流已达到模型 Token 用量上限。",
  "Workflow knowledge base is unavailable.": "工作流所需的知识库不可用，请检查知识库状态和授权。",
  "Workflow output exceeds 256 KiB.": "工作流输出超过 256 KiB，请缩小输出内容",
  "Workflow node output exceeds 256 KiB.":
    "工作流输出超过 256 KiB，请缩小输出内容",
  "Knowledge base has no indexed chunks.":
    "知识库暂无已索引的内容，请先完成索引",
  "Knowledge base is archived.": "知识库已归档",
  "Agent knowledge base is archived.": "知识库已归档",
  "Knowledge task queue is unavailable.":
    "知识库任务服务暂时不可用，请稍后重试",
  "Knowledge task retry limit reached.":
    "知识库任务已达到重试上限，请重新创建任务",
  "Stop the knowledge task before deleting it.":
    "请先停止知识库任务，再进行删除",
  "Chunk overlap must be smaller than chunk size.":
    "分段重叠长度必须小于分段长度",
  "Document preview must be generated before indexing.":
    "请先生成文档分段预览，再建立索引",
  "Document has no preview chunks.": "请先生成文档分段预览，再建立索引",
  "Document has no extractable text.": "文档中没有可提取的文本，请检查文件内容",
  "Document has no extractable chunks.":
    "文档中没有可提取的文本，请检查文件内容",
  "Document text extraction failed.": "文档内容提取失败，请检查文件是否损坏",
  "Agent attachment text could not be extracted.":
    "文档内容提取失败，请检查文件是否损坏",
  "Agent PDF attachment has no extractable text.":
    "PDF 中没有可提取的文字。请上传带文字层的 PDF，或在知识库导入时开启“识别 PDF 扫描页”。",
  "Workflow document content could not be extracted.":
    "文档内容提取失败，请检查文件是否损坏",
  "Document file is missing.": "文档内容不可用，请重新上传或解析",
  "Document Markdown is not available.": "文档内容不可用，请重新上传或解析",
  "Workflow document content is unavailable.":
    "文档内容不可用，请重新上传或解析",
  "QA import requires question/问题 and answer/答案 headers.":
    "问答表必须包含“问题”和“答案”表头",
  "QA import has no header row.": "问答表缺少表头或有效数据",
  "QA import has no data rows.": "问答表缺少表头或有效数据",
  "QA CSV must use UTF-8 encoding.": "问答 CSV 文件必须使用 UTF-8 编码",
  "QA import supports CSV and XLSX files only.":
    "问答导入仅支持 CSV 和 XLSX 文件",
  "Evaluation run is in progress.": "评测仍在运行，请完成后重试",
  "Evaluation task has no cases.": "请先添加有效的评测问题",
  "Evaluation text cannot be blank.": "请先添加有效的评测问题",
  "File upload is disabled.": "文件上传已关闭",
  "Upload files.": "请先选择要上传的文件",
  "Invalid MCP server URL.": "MCP 服务地址无效或无法解析，请检查配置",
  "MCP server URL is required.": "MCP 服务地址无效或无法解析，请检查配置",
  "HTTP MCP transports require a URL.":
    "MCP 服务地址无效或无法解析，请检查配置",
  "MCP stdio transport is no longer supported.":
    "本地 stdio MCP 已移除，请改用远程 HTTP 或 SSE MCP",
  "MCP stdio transport has been removed.":
    "本地 stdio MCP 已移除，请改用远程 HTTP 或 SSE MCP",
  "Unsupported MCP transport.":
    "本地 stdio MCP 已移除，请改用远程 HTTP 或 SSE MCP",
  "MCP server hostname could not be resolved.":
    "MCP 服务地址无效或无法解析，请检查配置",
  "MCP source is unavailable.": "MCP 服务不可用，请检查配置后重试",
  "MCP Tool source is unavailable.": "MCP 服务不可用，请检查配置后重试",
  "Agent MCP tool is not available.": "MCP 服务不可用，请检查配置后重试",
  "MCP server request failed.": "MCP 服务不可用，请检查配置后重试",
  "MCP server connection failed.": "无法连接 MCP 服务，请检查服务地址和网络。",
  "MCP server request timed out.": "MCP 服务请求超时，请检查服务状态和网络。",
  "MCP server authentication failed (HTTP 401).":
    "MCP 服务认证失败（HTTP 401），请检查凭据或重新授权。",
  "MCP server access denied (HTTP 403).":
    "MCP 服务拒绝访问（HTTP 403），请检查账号权限。",
  "MCP bridge request failed.": "MCP 服务不可用，请检查配置后重试",
  "MCP bridge could not start.": "MCP 服务不可用，请检查配置后重试",
  "MCP server host could not start.": "MCP 服务不可用，请检查配置后重试",
  "MCP OAuth access expired; reconnect the source.":
    "MCP 授权已失效，请重新连接",
  "MCP OAuth refresh failed; reconnect the source.":
    "MCP 授权已失效，请重新连接",
  "MCP OAuth refresh outcome is unknown; reconnect the source.":
    "MCP 授权已失效，请重新连接",
  "MCP OAuth requires reconnection.": "MCP 授权已失效，请重新连接",
  "OAuth state is invalid or expired.": "MCP 授权已失效，请重新连接",
  "Disconnect OAuth before changing its configuration.":
    "请先断开现有授权，再修改配置或重新连接",
  "Disconnect the existing OAuth grant before reconnecting.":
    "请先断开现有授权，再修改配置或重新连接",
  "Skill archive is missing SKILL.md.": "技能包必须包含且仅包含一个 SKILL.md",
  "Invalid Skill ZIP archive.": "技能包无效，请检查 ZIP 文件后重试。",
  "Invalid Skill archive size.": "技能包无效，请检查 ZIP 文件后重试。",
  "Skill package exceeds 64 files.": "技能包须为 1 字节至 2 MiB，且不超过 64 个文件",
  "Invalid Skill file path.": "技能包包含重复或不安全的文件路径",
  "SKILL.md must be UTF-8.": "请检查 SKILL.md 的 UTF-8 编码、YAML 名称和描述。",
  "Invalid SKILL.md YAML frontmatter.": "请检查 SKILL.md 的 UTF-8 编码、YAML 名称和描述。",
  "SKILL.md requires YAML frontmatter with name and description.":
    "请检查 SKILL.md 的 UTF-8 编码、YAML 名称和描述。",
  "SKILL.md requires a bounded name and description.":
    "请检查 SKILL.md 的 UTF-8 编码、YAML 名称和描述。",
  "Skill instructions must contain 1–12,000 characters.":
    "技能指令须包含 1 至 12,000 个字符。",
  "Skill archive must contain exactly one SKILL.md.":
    "技能包必须包含且仅包含一个 SKILL.md",
  "Skill package exceeds 2 MiB.":
    "技能包须为 1 字节至 2 MiB，且不超过 64 个文件",
  "Skill package exceeds its size or file-count limit.":
    "技能包须为 1 字节至 2 MiB，且不超过 64 个文件",
  "Skill upload must be between 1 byte and 2 MiB.":
    "技能包须为 1 字节至 2 MiB，且不超过 64 个文件",
  "Skill archive contains duplicate paths.": "技能包包含重复或不安全的文件路径",
  "Skill archive contains files outside its package root.":
    "技能包包含重复或不安全的文件路径",
  "Skill archives cannot contain links, special files or encrypted entries.":
    "技能包包含重复或不安全的文件路径",
  "Skill files must use relative, normalized paths.":
    "技能包包含重复或不安全的文件路径",
  "Pinned Skill definition changed.": "技能定义已变更或无效，请重新绑定",
  "Agent Skill definition is invalid.": "技能定义已变更或无效，请重新绑定",
  "Agent Skill snapshot is invalid.": "技能定义已变更或无效，请重新绑定",
  "Configure an active OpenAI-compatible image model in this workspace first.":
    "请先配置并启用可用的图像模型",
  "Configure an active image model in this workspace first.":
    "请先配置并启用可用的图像模型",
  "This provider does not support the selected image model.":
    "此供应商不支持所选生图模型，请检查模型名称。",
  "This OpenAI image model has been retired.":
    "此生图模型已下线，请在模型管理中更换为可用的 GPT Image 模型。",
  "Image model request parameters are invalid.":
    "生图参数不适用于该接口，请检查额外请求参数。",
  "This image model does not support 4K resolution.":
    "当前生图模型不支持 4K，请降低分辨率。",
  "These Bedrock image models require us-west-2.":
    "此生图模型仅在 AWS 的 us-west-2 区域可用。",
  "The queued image model is no longer active in this workspace.":
    "请先配置并启用可用的图像模型",
  "The selected image model is no longer available.":
    "请先配置并启用可用的图像模型",
  "The queued image model is no longer available.":
    "请先配置并启用可用的图像模型",
  "This image model only supports 1K resolution.":
    "当前生图模型仅支持 1K 分辨率，请调整分辨率或更换模型。",
  "This image model does not support the requested aspect ratio.":
    "当前生图模型不支持此比例，请调整画幅或更换模型。",
  "This image model does not support the requested quality.":
    "当前生图模型不支持此画质，请选择自动画质或更换模型。",
  "Image generation failed or returned an unusable image.":
    "图片生成失败或返回内容无效，请重试",
  "Image model returned no usable PNG image.":
    "图片生成失败或返回内容无效，请重试",
  "Image model returned invalid image data.":
    "图片生成失败或返回内容无效，请重试",
  "Image model returned an unexpected image format.":
    "图片生成失败或返回内容无效，请重试",
  "Image model returned an incomplete JSON response.":
    "图片生成失败或返回内容无效，请重试",
  "Image model returned an invalid JSON response.":
    "图片生成失败或返回内容无效，请重试",
  "Generated image exceeds the 5 MiB file limit.":
    "生成图片超过 5 MiB 大小限制",
  "Image model response exceeds the image size limit.":
    "生成图片超过 5 MiB 大小限制",
  "Image model configuration changed after this call was queued.":
    "图像模型配置已变更，请重新运行",
  "Archived announcement cannot be edited.": "已归档的公告无法编辑或发布",
  "Archived announcement cannot be published.": "已归档的公告无法编辑或发布",
  "Only archived announcements can be deleted.": "请先归档公告，再进行删除",
  "Announcement expiry must be after publication.":
    "公告过期时间必须晚于发布时间",
  "Automation is paused and cannot accept webhook events.":
    "自动化已暂停，暂时无法接收事件",
  "Webhook payload must be a JSON object.":
    "事件内容必须为有效的 UTF-8 JSON 对象",
  "Webhook payload must be valid UTF-8 JSON.":
    "事件内容必须为有效的 UTF-8 JSON 对象",
  "Webhook event ID already received with different payload.":
    "事件标识已使用，且本次内容与原事件不同",
  "Copy failed": "复制失败",
}

const MODEL_ERROR_REASONS: Record<string, TranslationKey> = {
  "invalid credentials": "认证失败，请检查供应商的访问凭据。",
  "access denied": "当前账号没有调用此模型的权限。",
  "model not found": "找不到模型或接口，请检查模型名称和 API URL。",
  "insufficient quota": "供应商账户的余额或额度不足。",
  "rate limit": "供应商限制了调用频率，请稍后重试。",
  "context length exceeded": "对话内容超过模型上下文限制，请新建对话",
  "request timed out": "请求超时，请稍后重试",
  "service unavailable": "模型服务暂时不可用，请稍后重试。",
  "connection failed": "无法连接模型服务，请检查 API URL 和网络。",
  "unsupported speech model": "请检查供应商是否支持该语音模型。",
  "invalid response": "模型响应格式不正确，请检查接口和模型类型。",
  "response exceeds size limit": "模型响应超出测试限制，请检查接口和模型参数。",
  "provider rejected the request": "供应商拒绝了请求，请检查模型和请求参数。",
}

const MODEL_STATUS_REASONS: Record<string, TranslationKey> = {
  401: MODEL_ERROR_REASONS["invalid credentials"],
  402: MODEL_ERROR_REASONS["insufficient quota"],
  403: MODEL_ERROR_REASONS["access denied"],
  404: MODEL_ERROR_REASONS["model not found"],
  405: MODEL_ERROR_REASONS["invalid response"],
  408: MODEL_ERROR_REASONS["request timed out"],
  429: MODEL_ERROR_REASONS["rate limit"],
  504: MODEL_ERROR_REASONS["request timed out"],
}

export function mcpTimeoutMessage(message: string, t: TFunction) {
  const match =
    /^MCP tool ([A-Za-z0-9_.-]{1,128}) timed out\.( Tool outcome is uncertain\. Check the external service before retrying\.)?$/.exec(
      message
    )
  if (!match) return null
  return t(
    match[2]
      ? "工具 {name} 调用超时，可能已在外部服务执行。请先核对结果再重试。"
      : "工具 {name} 调用超时。",
    { name: match[1] }
  )
}

function localizedMessage(
  message: string,
  t: TFunction,
  fallback: TranslationKey = "请求失败"
): string {
  const originalMessage = message.trim()
  message = originalMessage.replace(/^Value error, /, "")
  const key =
    (Object.hasOwn(API_ERROR_LABEL_KEYS, message)
      ? API_ERROR_LABEL_KEYS[message]
      : undefined) ??
    (Object.hasOwn(zhHans, message) ? (message as TranslationKey) : undefined)
  if (key) return t(key)
  const promptLimit = /^Image prompt exceeds the provider limit of (\d+) characters\.$/.exec(message)
  if (promptLimit) return t("请将生图提示词缩短至 {value} 个字符以内。", { value: promptLimit[1] })
  const preflight =
    /^Tool '(.{1,256})' cannot run for access source '[a-z_]+': (.+) \([a-z_]+\)\.$/.exec(message)
  if (preflight) {
    const [, name, detail] = preflight
    const reason = Object.hasOwn(API_ERROR_LABEL_KEYS, detail)
      ? t(API_ERROR_LABEL_KEYS[detail])
      : t("工具不可用，请刷新工具列表后重新选择")
    return t("“{name}”无法运行。{reason}", { name, reason })
  }
  const timeout = mcpTimeoutMessage(message, t)
  if (timeout) return timeout
  const diagnostic = /^(.+) \(code ([1-9]\d{0,8})\)$/.exec(message)
  if (diagnostic && Object.hasOwn(INTEGRATION_ERROR_LABEL_KEYS, diagnostic[1]))
    return t("{message}（错误码 {code}）", {
      message: t(INTEGRATION_ERROR_LABEL_KEYS[diagnostic[1]]),
      code: diagnostic[2],
    })
  const speechCode = /^Speech provider rejected the request \(code (\d{1,9})\)\.$/.exec(message)
  if (speechCode)
    return t("{message}（错误码 {code}）", {
      message: t("语音服务拒绝了转写请求，请核对凭据和模型权限。"),
      code: speechCode[1],
    })
  // Older Agent runs only stored the HTTP status. Never display raw provider
  // detail, even for an English UI or a replayed event from an older server.
  const agentStatus =
    /^Provider returned status ([45]\d{2})(?:: (.*?)\.?)?$/s.exec(message)
  const knowledgeStatus =
    /^Knowledge model test failed with provider status (\d{3})(?:: (.+))?\.$/s.exec(message)
  const modelTest =
    /^Model test (?:failed with provider status (\d{3})|request failed)(?:: (.+))?\.$/.exec(message)
  const modelError = agentStatus ?? knowledgeStatus ?? modelTest
  if (modelError) {
    const [, status, detail] = modelError
    const reason = t(
      Object.hasOwn(MODEL_ERROR_REASONS, detail)
        ? MODEL_ERROR_REASONS[detail]
        : MODEL_STATUS_REASONS[status] ??
            (status?.startsWith("5")
              ? MODEL_ERROR_REASONS["service unavailable"]
              : MODEL_ERROR_REASONS["provider rejected the request"])
    )
    if (agentStatus)
      return t("模型调用失败（HTTP {value}）。{reason}", { value: status, reason })
    if (knowledgeStatus)
      return t("检索模型测试失败（HTTP {value}）。{reason}", { value: status, reason })
    return status
      ? t("模型测试失败（HTTP {value}）\n{reason}", { value: status, reason })
      : t("模型测试失败。{reason}", { reason })
  }
  if (message.startsWith("Provider returned status ")) return t("Agent 回答失败")
  if (message.startsWith("Knowledge model test failed with provider status "))
    return t("检索模型测试失败，请检查连接配置后重试")
  const length =
    /^String should have (at least|at most) (\d+) characters?$/.exec(message)
  if (length)
    return t(
      length[1] === "at least"
        ? "至少输入 {value} 个字符"
        : "最多输入 {value} 个字符",
      { value: length[2] }
    )
  const bound =
    /^Input should be (greater than or equal to|less than or equal to|greater than|less than) (-?[\d.]+)$/.exec(
      message
    )
  if (bound)
    return t(
      bound[1] === "greater than or equal to"
        ? "数值必须大于或等于 {value}"
        : bound[1] === "less than or equal to"
          ? "数值必须小于或等于 {value}"
          : bound[1] === "greater than"
            ? "数值必须大于 {value}"
            : "数值必须小于 {value}",
      { value: bound[2] }
    )
  if (message === "Field required") return t("此项为必填项")
  if (/^Input should be a valid integer/.test(message))
    return t("请输入有效的整数")
  if (/^Input should be a valid number/.test(message))
    return t("请输入有效的数字")
  if (/^Input should be a valid string/.test(message))
    return t("请输入有效的文本")
  if (/^Input should be a valid boolean/.test(message))
    return t("请选择有效的开关值")
  if (/^Input should be a valid (?:dictionary|list|object)/.test(message))
    return t("输入参数无效，请检查后重试")
  if (message === "Request failed") return t("请求失败")
  // Keep upstream diagnostics on the error itself. Chinese UI must not fall
  // back to an untranslated provider, browser, or validation error.
  if (
    message &&
    (/^[^\p{L}]*\p{Script=Han}/u.test(message) ||
      t("请求失败") === "Request failed")
  ) {
    return originalMessage
  }
  return t(fallback)
}

const HTTP_ERROR_LABEL_KEYS: Record<number, TranslationKey> = {
  400: "输入参数无效，请检查后重试",
  408: "请求超时，请稍后重试",
  409: "操作冲突，请刷新后重试",
  413: "请求内容超过大小限制，请缩小后重试",
  415: "不支持的文件格式",
  422: "输入参数无效，请检查后重试",
  429: "请求过于频繁，请稍后重试",
  504: "请求超时，请稍后重试",
}

const VALIDATION_FIELD_KEYS: Record<string, TranslationKey> = {
  name: "名称",
  description: "描述",
  username: "用户名",
  email: "邮箱",
  password: "密码",
  current_password: "当前密码",
  new_password: "新密码",
  similarity: "相似度",
  limit: "返回数量",
  query: "查询内容",
}

/**
 * Converts an unknown error into a user-facing message.
 *
 * @param error - The error value to convert
 * @returns A localized message, with a translated fallback for unknown errors in Chinese
 */
export function getErrorMessage(error: unknown, t: TFunction) {
  if (error instanceof ApiError) {
    if (error.status === 401 && error.message === "Invalid credentials.") {
      return t("账号或密码错误")
    }
    if (error.status === 401) return t("请重新登录")
    if (
      error.status === 403 &&
      (error.message === "Weixin connection blocked." ||
        error.message === "Mailbox server is not allowed." ||
        error.message === "Mailbox access requires the account owner." ||
        error.message === "Only the task owner can authorize this integration." ||
        error.message === "Integration authorization request is no longer valid. Start a new task." ||
        error.message === "Private agents do not support external access.")
    )
      return localizedMessage(error.message, t)
    if (error.status === 403 || error.status === 404) {
      return t("资源不存在或无权访问")
    }
    if (error.validationIssues.length)
      return error.validationIssues
        .map((issue) => {
          const field = [...issue.loc]
            .reverse()
            .find(
              (part) =>
                typeof part === "string" &&
                Object.hasOwn(VALIDATION_FIELD_KEYS, part)
            )
          const reason = localizedMessage(
            issue.msg,
            t,
            "输入参数无效，请检查后重试"
          )
          return t("{name}：{reason}", {
            name: field ? t(VALIDATION_FIELD_KEYS[field]) : t("输入参数"),
            reason,
          })
        })
        .join("\n")
    const fallback =
      HTTP_ERROR_LABEL_KEYS[error.status] ??
      (error.status >= 500 ? "服务暂时不可用，请稍后重试" : "请求失败")
    return localizedMessage(error.message, t, fallback)
  }

  if (error instanceof Error) {
    if (/failed to fetch|networkerror|load failed/i.test(error.message)) {
      return t("网络连接失败，请稍后重试")
    }
    return localizedMessage(error.message, t)
  }

  return t("请求失败")
}
