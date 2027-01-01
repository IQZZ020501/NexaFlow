import type { TFunction } from "@/i18n"
import {
  artifactContentUrl,
  commandOutput,
  hasArtifactOutput,
  imageDownloadUrl,
} from "@/lib/agent-artifacts"
import { recoverAgentMarkdown } from "@/lib/agent-markdown"
import { getErrorMessage, mcpTimeoutMessage } from "@/lib/errors"
import { integrationSourceName, integrationToolName } from "@/lib/integrations"

export function commandFailure(event: ToolOutputEvent, t: TFunction) {
  const command = commandOutput(event)
  if (command?.timedOut) return t("命令执行超时")
  if (command?.code) return t("命令失败，退出码 {code}", { code: command.code })
}

export function executionWaitSummary(output: unknown, t: TFunction) {
  const reason = (output as { resource_wait?: { reason?: string } } | null)
    ?.resource_wait?.reason
  if (reason === "workspace_quota") return t("等待工作区执行额度")
  if (reason === "consumer_quota") return t("等待调用方执行额度")
  if (reason === "environment_cleanup") return t("等待旧执行环境清理")
  if (reason === "environment_owned") return t("等待执行环境释放")
  return t("等待执行资源")
}

type DisplayableTool = {
  kind?: string
  function_name: string
  display_name: string
  description: string
  availability?: string
}

type DisplayableToolSource = {
  kind: string
  name: string
}

type ToolOutputEvent = {
  tool_name?: string
  tool_kind?: string
  status?: string
  output?: unknown
}

export function withAgentAnswerLinks(
  content: string,
  events: readonly ToolOutputEvent[],
  t: TFunction
) {
  let answer = withArtifactDownloadLinks(content, events)
  for (const event of events) {
    const result = event.output
    if (
      event.tool_kind !== "builtin" ||
      event.tool_name !== "create_automation" ||
      event.status !== "succeeded" ||
      !result ||
      typeof result !== "object" ||
      !("id" in result) ||
      typeof result.id !== "string" ||
      !/^[\da-f-]{36}$/i.test(result.id)
    )
      continue
    const href = `/app/automations/${result.id}`
    if (!answer.includes(`](${href})`))
      answer += `\n\n[${t("自动化详情")}](${href})`
  }
  return answer
}

export function toolOutputText(event: ToolOutputEvent, t: TFunction) {
  if (typeof event.output !== "string")
    return JSON.stringify(event.output, null, 2)
  if (event.tool_kind === "mcp" && event.status === "failed")
    return mcpTimeoutMessage(event.output, t) ?? event.output
  return (event.tool_kind === "integration" ||
    (event.tool_kind === "builtin" &&
      (isAutomationTool(event.tool_name) ||
        event.tool_name === "web_search" ||
        event.tool_name === "generate_image"))) &&
    event.status === "failed"
    ? getErrorMessage(new Error(event.output), t)
    : event.output
}

/** Summarizes recognized input fields without surfacing arbitrary credentials. */
export function toolInputSummary(input?: Record<string, unknown>) {
  for (const field of ["command", "filename", "relative_path", "path", "query"]) {
    const value = input?.[field]
    if (typeof value !== "string" || !value.trim()) continue
    const text = value.trim().replace(/\s+/g, " ")
    const characters = Array.from(text)
    return {
      text: characters.length > 96 ? `${characters.slice(0, 96).join("")}…` : text,
      ...(characters.length > 96 && { fullText: text }),
      isCode: field !== "query",
    }
  }
  return null
}

const ARTIFACT_URL_PATTERN =
  /(?:https?:\/\/[^\s<>()\x5B\x5D]+)?\/api\/v1\/artifacts\/[A-Za-z0-9._~-]+(?:\/content)?/g
const IMAGE_PREVIEW_LINK_LINE =
  /^[ \t]*(?:[-*+•]|\d+[.)])?[ \t]*(?:[*_]{1,2})?(?:预览链接|预览地址|preview (?:link|url))[ \t]*[：:][ \t]*(?:[*_]{1,2})?[^\r\n]*(?:\r?\n|$)/gim
const IMAGE_PREVIEW_URL_LINE =
  /^[ \t]*(?:[-*+•]|\d+[.)])?[ \t]*(?:[*_]{1,2})?(?:图片)?预览[ \t]*[：:][ \t]*(?:[*_]{1,2})?[^\r\n]*(?:\r?\n|$)/gim
const ARTIFACT_TOOL_FUNCTIONS = new Set([
  "create_artifact",
  "documents_skill",
  "pdf_skill",
  "pptx_skill",
  "spreadsheets_skill",
  "generate_image",
  "bash",
  "network_bash",
  "run_skill_script",
])

function artifactLink(filename: string, downloadUrl: string) {
  return `[${filename.replace(/[\x5B\x5D]/g, "\\$&")}](${downloadUrl})`
}

function replaceArtifactReferences(
  content: string,
  downloadUrl: string,
  link: string
) {
  const escapedUrl = downloadUrl.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  return content.replace(
    new RegExp(
      `\\[[^\\]\\n]*\\]\\s*\\(\\s*(?:https?:\\/\\/[^\\s<>()\\[\\]]+)?${escapedUrl}\\s*\\)|<${escapedUrl}>|${escapedUrl}`,
      "g"
    ),
    link
  )
}

function artifactFilenameFromContent(content: string) {
  const match = content.match(
    /(?:文件名|filename)\s*[：:]\s*[`*\x5B]*([^\s`*\x5B\x5D()<>{}（）]+\.[A-Za-z0-9]{1,10})/i
  )
  return match?.[1] ?? null
}

export function withArtifactDownloadLinksInContent(content: string) {
  const urls = [...new Set(content.match(ARTIFACT_URL_PATTERN) ?? [])]
  const filename = artifactFilenameFromContent(content)
  if (urls.length === 0 || !filename) return content

  let value = content
  for (const rawUrl of urls) {
    const url = rawUrl.match(
      /\/api\/v1\/artifacts\/[A-Za-z0-9._~-]+(?:\/content)?/
    )?.[0]
    if (url)
      value = replaceArtifactReferences(value, url, artifactLink(filename, url))
  }
  return value
}

const automationLabels = {
  create_automation: "创建自动化",
  list_automations: "查询自动化",
  update_automation: "编辑自动化",
  pause_automation: "暂停自动化",
  resume_automation: "恢复自动化",
  delete_automation: "删除自动化",
} as const

export function isAutomationTool(
  name?: string
): name is keyof typeof automationLabels {
  return !!name && Object.hasOwn(automationLabels, name)
}

export function builtinSkillDisplayName(functionName: string, t: TFunction) {
  if (functionName === "documents_skill") return t("生成 Word")
  if (functionName === "pdf_skill") return t("生成 PDF")
  if (functionName === "pptx_skill") return t("生成 PPT")
  if (functionName === "spreadsheets_skill") return t("生成 Excel")
  if (functionName === "skill_creator") return t("技能创建")
  return null
}

export function builtinToolDisplayName(functionName: string, t: TFunction) {
  if (functionName === "search_knowledge") return t("知识库检索")
  if (functionName === "connect_integration") return t("连接集成")
  if (functionName === "ask_user") return t("询问用户")
  if (isAutomationTool(functionName)) return t(automationLabels[functionName])
  if (functionName === "view_image") return t("查看图片")
  if (functionName === "bash") return t("命令行")
  if (functionName === "network_bash") return t("联网命令")
  if (functionName === "install_dependencies") return t("安装命令依赖")
  if (functionName === "create_artifact") return t("创建文件")
  if (functionName === "run_skill_script") return t("技能脚本")
  if (functionName === "generate_image") return t("图片生成")
  return builtinSkillDisplayName(functionName, t)
}

/** Uses short action labels in execution history while catalogs keep their names. */
export function toolActivityName(
  tool: { tool_name?: string; tool_label?: string; tool_kind?: string },
  t: TFunction
) {
  const name = tool.tool_name ?? ""
  if (
    tool.tool_kind === "knowledge" ||
    name === "search_knowledge" ||
    name === "knowledge_retrieval"
  )
    return t("查阅知识库")
  if (name === "spawn_agent") return t("分配子任务")
  if (name === "wait_agent") return t("等待子任务")
  if (tool.tool_kind === "builtin" && name === "send_message")
    return t("向子任务发消息")
  if (tool.tool_kind === "builtin" && name === "followup_task")
    return t("追问子任务")
  if (name === "bash") return t("运行命令")
  if (name === "activate_tools") return t("启用工具")
  if (name === "search_tools") return t("搜索工具")
  if (name === "read_tool_result") return t("读取工具结果")
  if (name === "read_conversation_history") return t("读取历史对话")
  if (name === "read_referenced_conversation") return t("读取引用对话")
  if (name === "load_skill") return t("加载技能")
  if (name === "read_skill_file") return t("读取技能文件")
  if (name === "run_skill_script") return t("运行技能脚本")
  if (name === "install_skill_dependencies") return t("安装技能依赖")

  const normalized = name.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase()
  if (/^(?:mcp_)?tavily_research(?:_[a-f0-9]{8,56})?$/.test(normalized))
    return t("Tavily 深度研究")
  if (
    /(?:^|_)(?:tavily_search|web_search|search_web)(?:_|$)/.test(normalized)
  ) {
    return t("搜索网页")
  }
  if (
    /(?:^|_)(?:tavily_extract|tavily_crawl|fetch|fetch_url|web_fetch)(?:_|$)/.test(
      normalized
    )
  ) {
    return t("读取网页")
  }
  return (
    builtinToolDisplayName(name, t) ??
    integrationToolName(name, t) ??
    (tool.tool_label || name)
  )
}

export function withArtifactDownloadLinks(
  content: string,
  events: readonly ToolOutputEvent[]
) {
  events = events.flatMap((event) => {
    const output = event.output
    if (
      (event.tool_name === "bash" ||
        event.tool_name === "network_bash" ||
        event.tool_name === "run_skill_script") &&
      output &&
      typeof output === "object" &&
      "artifacts" in output &&
      Array.isArray(output.artifacts)
    ) {
      return output.artifacts.map((artifact: unknown) => ({
        ...event,
        status: hasArtifactOutput(event) ? "succeeded" : event.status,
        output: artifact,
      }))
    }
    return [event]
  })
  let value = recoverAgentMarkdown(content)
  const artifacts: Array<{
    sourceFilename: string
    downloadUrl: string
    sourceDownloadUrl: string
    previewUrl?: string
    sourcePreviewUrl?: string
  }> = []
  const filenames = new Set<string>()
  const linkedUrls = new Set<string>()

  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]
    if (
      !ARTIFACT_TOOL_FUNCTIONS.has(event.tool_name ?? "") ||
      event.status !== "succeeded" ||
      !event.output ||
      typeof event.output !== "object"
    )
      continue
    const output = event.output as Record<string, unknown>
    const sourceFilename =
      typeof output.relative_path === "string" && output.relative_path
        ? output.relative_path
        : typeof output.filename === "string"
          ? output.filename.trim()
          : ""
    const sourceDownloadUrl =
      typeof output.download_url === "string" ? output.download_url.trim() : ""
    const isGeneratedImage = event.tool_name === "generate_image"
    if (
      !sourceFilename ||
      !sourceDownloadUrl.startsWith("/api/v1/artifacts/") ||
      (!isGeneratedImage && filenames.has(sourceFilename)) ||
      linkedUrls.has(sourceDownloadUrl)
    )
      continue
    const downloadUrl = isGeneratedImage
      ? imageDownloadUrl(output, sourceDownloadUrl)
      : (artifactContentUrl(output) ?? sourceDownloadUrl)
    filenames.add(sourceFilename)
    linkedUrls.add(sourceDownloadUrl)
    const sourcePreviewUrl =
      isGeneratedImage && output.preview_url === `${sourceDownloadUrl}/preview`
        ? output.preview_url
        : undefined
    const previewUrl = sourcePreviewUrl ? `${downloadUrl}/preview` : undefined
    artifacts.push({
      sourceFilename,
      downloadUrl,
      sourceDownloadUrl,
      previewUrl,
      sourcePreviewUrl,
    })
  }

  // A copied signed URL can be truncated or refer to an older export. Match
  // only whole names from this answer's successful tool results. Two files
  // sharing a basename must be distinguished by path.
  const byName = new Map<string, string | null>()
  for (const { sourceFilename, downloadUrl, previewUrl } of artifacts) {
    linkedUrls.add(downloadUrl)
    if (previewUrl) continue
    for (const name of new Set([
      sourceFilename,
      sourceFilename.split("/").at(-1)!,
    ])) {
      byName.set(
        name,
        byName.has(name) ? null : artifactLink(sourceFilename, downloadUrl)
      )
    }
  }
  if (byName.size) {
    value = value.replace(
      /(?<!!)\[([^\]\r\n]+)\]\s*\(\s*(?:https?:\/\/[^\s<>()\x5B\x5D]+)?(\/api\/v1\/artifacts\/[A-Za-z0-9._~-]+(?:\/content)?)\s*\)/g,
      (link, label: string, url: string) =>
        linkedUrls.has(url) ? link : (byName.get(label.trim()) ?? link)
    )
  }

  for (const {
    sourceFilename,
    downloadUrl,
    sourceDownloadUrl,
    previewUrl,
    sourcePreviewUrl,
  } of artifacts.reverse()) {
    if (previewUrl) {
      value = value.replace(IMAGE_PREVIEW_LINK_LINE, "")
      value = value.replace(IMAGE_PREVIEW_URL_LINE, (line) =>
        line.includes(previewUrl) ||
        (sourcePreviewUrl && line.includes(sourcePreviewUrl))
          ? ""
          : line
      )
      if (sourcePreviewUrl && sourcePreviewUrl !== previewUrl) {
        value = value.replaceAll(sourcePreviewUrl, previewUrl)
      }
    }
    const link = artifactLink(sourceFilename, downloadUrl)
    let wasMentioned = value.includes(sourceFilename)
    for (const referencedUrl of new Set([sourceDownloadUrl, downloadUrl])) {
      const escapedUrl = referencedUrl.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
      const artifactUrl = `(?:https?:\\/\\/[^\\s<>()\\[\\]]+)?${escapedUrl}(?![A-Za-z0-9._~-]|/)`
      wasMentioned ||= new RegExp(artifactUrl).test(value)
      value = value.replace(
        new RegExp(
          `\\[[^\\]\\n]*\\]\\s*\\(\\s*${artifactUrl}\\s*\\)|<${artifactUrl}>|\\x60${artifactUrl}\\x60|${artifactUrl}`,
          "g"
        ),
        link
      )
    }
    if ((wasMentioned || previewUrl) && !value.includes(`](${downloadUrl})`)) {
      value = `${value.trimEnd()}\n\n${link}`
    }
  }

  if (artifacts.length === 1) {
    const { sourceFilename, downloadUrl } = artifacts[0]!
    const artifactUrl =
      "(?:https?:\\/\\/[^\\s<>()\\[\\]]+)?\\/api\\/v1\\/artifacts\\/[A-Za-z0-9._~-]+(?:\\/content)?(?![A-Za-z0-9._~-]|/)"
    value = value.replace(
      new RegExp(
        `\\[[^\\]\\n]*\\]\\s*\\(\\s*${artifactUrl}\\s*\\)|<${artifactUrl}>|\\x60${artifactUrl}\\x60|${artifactUrl}`,
        "g"
      ),
      artifactLink(sourceFilename, downloadUrl)
    )
  }
  for (const { sourceFilename, previewUrl } of artifacts) {
    if (!previewUrl) continue
    const hasEmbeddedPreview = [
      ...value.matchAll(
        /!\[[^\]\r\n]*\]\((\/api\/v1\/artifacts\/[A-Za-z0-9._~-]+\/preview)\)/g
      ),
    ].some((match) => match[1] === previewUrl)
    if (!hasEmbeddedPreview) {
      value = `${value.trimEnd()}\n\n![${sourceFilename.replace(/[\x5B\x5D]/g, "\\$&")}](${previewUrl})`
    }
  }
  return value
}

/**
 * Resolves the localized display name for a tool.
 *
 * @param tool - The tool whose display name is resolved
 * @param t - The translation function
 * @returns The localized display name for built-in tools or the tool's configured display name
 */
export function toolDisplayName(tool: DisplayableTool, t: TFunction) {
  if (tool.kind === "builtin" && tool.function_name === "web_search")
    return t("联网搜索")
  return (
    builtinToolDisplayName(tool.function_name, t) ??
    integrationToolName(tool.function_name, t) ??
    tool.display_name
  )
}

/**
 * Resolves the localized display description for a tool.
 *
 * @param tool - The tool whose description should be determined
 * @param t - The translation function
 * @returns The localized description for a built-in tool or the tool's configured description
 */
export function toolDisplayDescription(tool: DisplayableTool, t: TFunction) {
  if (tool.kind === "builtin" && tool.function_name === "web_search") {
    return tool.availability === "unavailable"
      ? t("尚未配置联网搜索，请联系管理员设置 SearXNG。")
      : t("通过 SearXNG 搜索公开网页，返回标题、链接和摘要。请勿输入敏感信息。")
  }
  const integrationLabel = integrationToolName(tool.function_name, t)
  if (integrationLabel) return integrationLabel
  if (tool.function_name === "bash") {
    return t("在 Run 的私有沙箱中执行命令，保留文件并生成可下载的结果。")
  }
  if (tool.function_name === "create_artifact") {
    return t(
      "根据文件名和内容创建可下载文件；文本文件直接保存，复杂格式由平台生成。"
    )
  }
  if (tool.function_name === "documents_skill") {
    return t("加载 Word 文档处理指引，在沙箱中读取、创建或修改 DOCX。")
  }
  if (tool.function_name === "pdf_skill") {
    return t("加载 PDF 处理指引，在沙箱中读取、转换或修改 PDF。")
  }
  if (tool.function_name === "pptx_skill") {
    return t("加载 PPT 处理指引，在沙箱中自由设计或修改演示文稿。")
  }
  if (tool.function_name === "spreadsheets_skill") {
    return t("加载表格处理指引，在沙箱中分析 CSV 或修改 Excel。")
  }
  if (tool.function_name === "run_skill_script") {
    return t("在隔离沙箱中运行已授权技能的 Python 或 JavaScript 脚本。")
  }
  if (tool.function_name === "skill_creator") {
    return t("生成可导入的技能包；不自动发布或授权。")
  }
  if (tool.function_name === "generate_image") {
    return t("使用 Agent 选定的生图模型生成图片；每次调用需要确认。")
  }
  return tool.description
}

/**
 * Provides the localized display name for a tool source.
 *
 * @param source - The tool source whose display name is determined
 * @param t - The translation function
 * @returns The localized built-in label or the source's configured name
 */
export function toolSourceDisplayName(
  source: DisplayableToolSource,
  t: TFunction
) {
  if (source.kind === "builtin") return t("内置")
  if (source.kind === "integration") {
    const key = integrationSourceName(source.name)
    if (key) return t(key)
  }
  return source.name
}
