"use client"

import * as React from "react"
import {
  DownloadIcon,
  EllipsisIcon,
  LoaderCircleIcon,
  PencilIcon,
  PinIcon,
  PinOffIcon,
  Trash2Icon,
} from "lucide-react"

import {
  attentionLabel,
  ConversationActivity,
  type HistoryItem,
  type UpdateConversation,
} from "@/components/apps/conversation-activity"
import { ConversationHistoryButton } from "@/components/apps/conversation-history-button"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Input } from "@/components/ui/input"
import { useLanguage } from "@/contexts/language-provider"
import { useSession } from "@/contexts/session-context"
import type { PublicAgentConversation } from "@/lib/api/public-agents"
import type { PublicWorkflowConversation } from "@/lib/api/public-workflows"
import { getErrorMessage } from "@/lib/errors"
import { cn } from "@/lib/utils"

type Chat = HistoryItem<PublicAgentConversation | PublicWorkflowConversation>

export function ConversationHistoryRow({
  conversation,
  fallbackTitle,
  active,
  appName,
  projectName,
  showPreview,
  getAnswer,
  onSelect,
  onExport,
  onDelete,
  onPin,
  onRename,
  busy,
  disabled,
  children,
}: {
  conversation: Chat
  fallbackTitle: string
  active: boolean
  appName: string
  projectName?: string
  showPreview: boolean
  getAnswer: () => string
  onSelect: (id: string) => void
  onExport: (id: string) => void
  onDelete: (id: string) => void
  onPin: (pinned: boolean) => Promise<void>
  onRename: (title: string, opener: HTMLButtonElement | null) => void
  busy: boolean
  disabled: boolean
  children?: React.ReactNode
}) {
  const { t } = useLanguage()
  const { notify } = useSession()
  const trigger = React.useRef<HTMLButtonElement>(null)
  const [saving, setSaving] = React.useState(false)
  const { conversation_id: id, pinned, status } = conversation
  const title = conversation.title || fallbackTitle
  const attention = attentionLabel(conversation)
  const unread = !active && conversation.unread
  const PinAction = pinned ? PinOffIcon : PinIcon

  async function togglePin() {
    setSaving(true)
    try {
      await onPin(!pinned)
    } catch (reason) {
      notify("error", getErrorMessage(reason, t))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div
      className={cn(
        "group flex min-w-0 items-center gap-1 rounded-md py-0.5 transition-colors hover:bg-muted",
        projectName && !attention ? "px-1" : "px-2",
        active && "bg-muted"
      )}
    >
      {pinned && (
        <PinIcon
          role="img"
          aria-label={t("置顶")}
          className="size-3.5 shrink-0 text-muted-foreground"
        />
      )}
      <ConversationHistoryButton
        conversation={conversation}
        title={title}
        getAnswer={getAnswer}
        appName={appName}
        projectName={projectName}
        active={active}
        onSelect={onSelect}
        showPreview={showPreview}
      />
      {attention ? (
        <span
          className="max-w-[48%] text-right text-xs leading-tight text-primary"
          title={t(attention)}
        >
          {t(attention)}
        </span>
      ) : unread ? (
        <span
          role="img"
          aria-label={t("未读")}
          className="size-2 shrink-0 rounded-full bg-primary"
        />
      ) : !active ? (
        <ConversationActivity status={status} />
      ) : null}
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <Button
            ref={trigger}
            type="button"
            variant="ghost"
            size="icon-xs"
            className="size-8 shrink-0 rounded-md p-0 text-muted-foreground sm:size-5"
            aria-label={t("更多")}
            title={t("更多")}
            disabled={disabled || saving}
          >
            {busy || saving ? (
              <LoaderCircleIcon className="animate-spin" />
            ) : (
              <EllipsisIcon />
            )}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          side="right"
          align="start"
          sideOffset={6}
          className="w-max max-w-48 min-w-40"
        >
          <DropdownMenuItem
            className="text-xs"
            onSelect={() => void togglePin()}
          >
            <PinAction />
            {pinned ? t("取消置顶") : t("置顶对话")}
          </DropdownMenuItem>
          <DropdownMenuItem
            className="text-xs"
            onSelect={() => onRename(title, trigger.current)}
          >
            <PencilIcon />
            {t("重命名")}
          </DropdownMenuItem>
          <DropdownMenuItem className="text-xs" onSelect={() => onExport(id)}>
            <DownloadIcon />
            {t("导出对话")}
          </DropdownMenuItem>
          {children}
          <DropdownMenuSeparator />
          <DropdownMenuItem
            variant="destructive"
            className="text-xs"
            onSelect={() => onDelete(id)}
          >
            <Trash2Icon />
            {t("删除对话")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}

// Keep the editor mounted when a background reply moves to a different group.
export function useConversationRename<T>(update: UpdateConversation<T>) {
  const { t } = useLanguage()
  const [editor, setEditor] = React.useState<{
    item: T
    opener: HTMLButtonElement | null
  } | null>(null)
  const [draft, setDraft] = React.useState("")
  const [saving, setSaving] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)

  function openRename(
    item: T,
    title: string,
    opener: HTMLButtonElement | null
  ) {
    setError(null)
    const initial = title.replace(/[\r\n\t\u2028\u2029]+/g, " ")
    setDraft(Array.from(initial).slice(0, 100).join(""))
    setEditor({ item, opener })
  }

  async function rename(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!editor || saving || !draft.trim()) return
    setSaving(true)
    setError(null)
    try {
      await update(editor.item, { title: draft.trim() })
      setEditor(null)
    } catch (reason) {
      setError(getErrorMessage(reason, t))
    } finally {
      setSaving(false)
    }
  }

  const renameDialog = editor && (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!saving && !open) setEditor(null)
      }}
    >
      <DialogContent
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          editor.opener?.focus({ preventScroll: true })
        }}
      >
        <DialogHeader>
          <DialogTitle>{t("重命名对话")}</DialogTitle>
          <DialogDescription>
            {t("只更改对话名称，保留原始提问和回答。")}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={rename} className="space-y-4">
          <label className="grid gap-2 text-sm">
            {t("对话名称")}
            <Input
              required
              value={draft}
              disabled={saving}
              maxLength={100}
              onFocus={(event) => event.target.select()}
              onChange={(event) => setDraft(event.target.value)}
            />
          </label>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={saving}
              onClick={() => setEditor(null)}
            >
              {t("取消")}
            </Button>
            <Button type="submit" disabled={saving || !draft.trim()}>
              {saving && <LoaderCircleIcon className="animate-spin" />}
              {t("保存")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
  return { openRename, renameDialog }
}
