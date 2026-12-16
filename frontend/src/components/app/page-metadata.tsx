"use client"

import { usePathname } from "next/navigation"

import { useLanguage } from "@/contexts/language-provider"
import type { TranslationKey } from "@/i18n"

const pageLabels = new Map<string, TranslationKey>([
  ["/login", "登录"],
  ["/auth/complete", "企业登录"],
  ["/forgot-password", "忘记密码"],
  ["/reset-password", "重置密码"],
  ["/invite", "接受工作空间邀请"],
  ["/chat", "应用对话"],
  ["/agent-api", "Agent API 文档"],
  ["/workflow-api", "工作流 API 文档"],
  ["/workflow", "工作流设置"],
  ["/app/apps", "应用"],
  ["/app/automations", "自动化"],
  ["/app/knowledge", "知识库"],
  ["/app/models", "模型"],
  ["/app/tools", "工具"],
  ["/app/mcp", "MCP Server"],
  ["/app/messages", "消息中心"],
  ["/app/memories", "记忆与个性化"],
  ["/system", "系统管理"],
  ["/system/workspaces", "工作空间"],
  ["/system/teams", "团队"],
  ["/system/team-members", "团队成员"],
  ["/system/users", "用户管理"],
  ["/system/memories", "记忆与个性化"],
  ["/system/permissions", "资源授权"],
  ["/system/audit", "审计日志"],
  ["/system/analytics", "数据大屏"],
  ["/system/announcements", "公告管理"],
  ["/system/operations", "系统运行"],
  ["/system/security-center", "安全中心"],
  ["/system/email", "SMTP 邮件"],
  ["/system/identity", "企业登录"],
  ["/system/governance", "工作空间治理"],
  ["/system/security", "会话安全"],
])

const views = new Map<string, TranslationKey>([
  ["settings", "设置"],
  ["logs", "对话日志"],
  ["monitoring", "监控统计"],
  ["users", "对话用户"],
  ["tasks", "任务"],
  ["evaluation", "检索评测"],
  ["upload", "上传文档"],
])

/** Use stable labels. Never include invitation tokens or user data in the title. */
export function pageLabel(pathname: string): TranslationKey | undefined {
  const [, area, page, id, view, detail] = pathname.split("/")
  if (area === "chat" && id === "memory") return "记忆与个性化"
  if (area === "chat" && id === "projects") return "项目"
  if (area !== "app" && area !== "system" && area !== "auth") {
    return pageLabels.get(`/${area}`)
  }
  if (area === "app" && id) {
    if (page === "tools" && id === "integrations") return "集成"
    if (page === "automations") return "自动化详情"
    if (page === "apps") return views.get(view) ?? "概览"
    if (page === "knowledge") {
      if (view === "upload" && detail === "segment") return "分段"
      return views.get(view) ?? "文档"
    }
  }
  return pageLabels.get(page ? `/${area}/${page}` : `/${area}`)
}

export function PageMetadata() {
  const { t } = useLanguage()
  const pathname = usePathname()
  const label = pageLabel(pathname)
  const title = label ? `${t(label)} · NexaFlow` : "NexaFlow"
  const description = t(
    "编排业务流程、知识库和模型能力，构建可运行的 AI 应用。"
  )
  return (
    <>
      <title>{title}</title>
      <meta name="description" content={description} />
      <meta property="og:type" content="website" />
      <meta property="og:title" content={title} />
      <meta property="og:description" content={description} />
      {/* Public pages supply an absolute URL from their dynamic layout. */}
      {!/^\/(chat|agent-api|workflow-api|invite)\//.test(pathname) && (
        <meta property="og:image" content="/NexaFlow-logo.png" />
      )}
    </>
  )
}
