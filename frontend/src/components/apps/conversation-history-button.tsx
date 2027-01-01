"use client"

import * as React from "react"
import { FolderIcon, WorkflowIcon } from "lucide-react"

import { AgentChatIcon } from "@/components/agents/agent-chat-icon"
import {
  activityLabel,
  attentionLabel,
} from "@/components/apps/conversation-activity"
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { useLanguage } from "@/contexts/language-provider"
import { languageLocales } from "@/i18n"
import type { PublicAgentConversation } from "@/lib/api/public-agents"
import type { PublicWorkflowConversation } from "@/lib/api/public-workflows"
import { formatDate, formatDateTime } from "@/lib/display"

type PreviewProps = {
  conversation: PublicAgentConversation | PublicWorkflowConversation
  title: string
  appName: string
  projectName?: string
  getAnswer: () => string
}

function formatUpdateTime(value: string, now: number, locale: string) {
  const minutes = Math.max(0, Math.floor((now - Date.parse(value)) / 60_000))
  if (!Number.isFinite(minutes)) return null
  if (minutes >= 7 * 24 * 60) return formatDate(value, locale)
  const relative = new Intl.RelativeTimeFormat(locale, {
    numeric: minutes < 1 ? "auto" : "always",
  })
  if (minutes < 1) return relative.format(0, "second")
  if (minutes < 60) return relative.format(-minutes, "minute")
  if (minutes < 24 * 60)
    return relative.format(-Math.floor(minutes / 60), "hour")
  return relative.format(-Math.floor(minutes / (24 * 60)), "day")
}

function answerPreview(text: string) {
  return text
    .slice(0, 512)
    .replace(/!?\[([^\]\n]*)\]\([^\n)]*\)/g, "$1")
    .replace(/^\s*(?:#{1,6}|[-*+>])\s+/gm, "")
    .replace(/\*\*|`|~~/g, "")
    .replace(/\s+/g, " ")
    .trim()
}

function emptyAnswerLabel(status: string) {
  switch (status) {
    case "failed":
      return "运行失败"
    case "cancelled":
      return "已取消"
    case "awaiting_approval":
    case "awaiting_approval_v2":
      return "等待审批"
    case "awaiting_input":
    case "awaiting_input_v2":
      return "等待输入"
    default:
      return activityLabel(status) ?? "暂无内容"
  }
}

function ConversationPreview({
  conversation,
  title,
  appName,
  projectName,
  getAnswer,
}: PreviewProps) {
  const { t, language } = useLanguage()
  const [now] = React.useState(Date.now)
  const locale = languageLocales[language]
  const timestamp = formatUpdateTime(conversation.updated_at, now, locale)
  const AppIcon = "inputs" in conversation ? WorkflowIcon : AgentChatIcon
  const answer = answerPreview(getAnswer())
  return (
    <>
      <div className="space-y-1.5 px-3.5 py-3">
        <div className="flex items-center gap-3">
          <p className="min-w-0 flex-1 text-sm font-semibold wrap-anywhere">
            {title}
          </p>
          {timestamp ? (
            <time
              dateTime={conversation.updated_at}
              title={formatDateTime(conversation.updated_at, locale)}
              className="shrink-0 text-xs text-muted-foreground tabular-nums"
            >
              {timestamp}
            </time>
          ) : null}
        </div>
        <p className="line-clamp-2 text-[13px] leading-5 [overflow-wrap:anywhere] text-muted-foreground">
          {answer || t(emptyAnswerLabel(conversation.status))}
        </p>
      </div>
      <div className="space-y-2 border-t px-3.5 py-3 text-xs text-muted-foreground">
        {projectName ? (
          <div className="flex items-center gap-2">
            <FolderIcon aria-hidden="true" className="size-3.5 shrink-0" />
            <span className="wrap-anywhere">{projectName}</span>
          </div>
        ) : null}
        <div className="flex items-center gap-2">
          <AppIcon aria-hidden="true" className="size-3.5 shrink-0" />
          <span className="wrap-anywhere">{appName}</span>
        </div>
      </div>
    </>
  )
}

export function ConversationHistoryButton({
  active,
  onSelect,
  showPreview,
  ...preview
}: PreviewProps & {
  active: boolean
  onSelect: (id: string) => void
  showPreview: boolean
}) {
  const button = (
    <button
      type="button"
      className="min-w-0 flex-1 rounded-md px-1 py-1 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
      aria-current={active ? "page" : undefined}
      onClick={() => onSelect(preview.conversation.conversation_id)}
    >
      <span className="block truncate text-sm font-normal">
        {preview.title}
      </span>
    </button>
  )
  if (!showPreview) return button

  // Leave room for the row's menu and any background activity indicator.
  const hasAttention = !!attentionLabel(preview.conversation)
  const showActivity = !active && activityLabel(preview.conversation.status)
  return (
    <TooltipProvider delayDuration={350} disableHoverableContent>
      <Tooltip>
        <TooltipTrigger asChild>{button}</TooltipTrigger>
        <TooltipContent
          side="right"
          align="start"
          sideOffset={hasAttention ? 142 : showActivity ? 74 : 56}
          alignOffset={-8}
          collisionPadding={12}
          className="pointer-events-none w-[19rem] max-w-[calc(100vw-1.5rem)] rounded-xl p-0 shadow-lg"
        >
          <ConversationPreview {...preview} />
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  )
}
