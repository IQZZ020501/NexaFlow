"use client"

import * as React from "react"
import { PlusIcon, Trash2Icon } from "lucide-react"

import { useConfirmDialog } from "@/components/app/confirm-dialog"
import { OperationNotification } from "@/components/app/operation-notification"
import type { AppNotification } from "@/lib/notifications"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { useLanguage } from "@/contexts/language-provider"
import type { AccessToken } from "@/lib/api-client"
import {
  createInterest,
  deleteInterest,
  updateInterest,
  type Interest,
  type InterestDecision,
  type MemoryProfile,
} from "@/lib/api/memories"

type Props = {
  workspaceId: string
  token: AccessToken
  interests: Interest[]
  busy: boolean
  mutate: (
    action: () => Promise<MemoryProfile | void>,
    success: string,
    notify: (value: AppNotification) => void
  ) => Promise<boolean>
}

type Editor = { id?: string; topic: string; keywords: string }

export function InterestTopics({
  workspaceId,
  token,
  interests,
  busy,
  mutate,
}: Props) {
  const { t } = useLanguage()
  const [open, setOpen] = React.useState(false)
  const [notification, setNotification] =
    React.useState<AppNotification | null>(null)
  const [editor, setEditor] = React.useState<Editor | null>(null)
  const [confirm, confirmDialog] = useConfirmDialog()
  const keywordHint = React.useId()
  const trigger = React.useRef<HTMLButtonElement>(null)
  const pending = interests.filter((item) => item.status === "pending")
  const groups = [
    { title: t("待确认"), items: pending },
    {
      title: t("已关注"),
      items: interests.filter((item) => item.status === "confirmed"),
    },
    {
      title: t("已屏蔽"),
      items: interests.filter((item) => item.status === "dismissed"),
    },
  ]
  const keywords = (editor?.keywords ?? "")
    .split(/[,，、]/)
    .map((word) => word.trim())
    .filter(Boolean)
  const invalid =
    keywords.length > 6 || keywords.some((word) => word.length > 32)

  function close() {
    if (busy) return
    setEditor(null)
    setNotification(null)
    setOpen(false)
  }

  function apply(action: () => Promise<MemoryProfile | void>) {
    return mutate(action, t("兴趣主题已更新"), setNotification)
  }

  async function save(event: React.FormEvent) {
    event.preventDefault()
    if (!editor?.topic.trim() || invalid) return
    const { id, topic } = editor
    const draft = { topic: topic.trim(), keywords }
    const saved = await apply(() =>
      id
        ? updateInterest(workspaceId, token, id, draft)
        : createInterest(workspaceId, token, draft)
    )
    if (saved) setEditor(null)
  }

  async function remove(item: Interest) {
    const accepted = await confirm({
      title: t("删除兴趣主题"),
      description: t("删除“{topic}”后，新的对话仍可能让系统再次建议该主题。", {
        topic: item.topic,
      }),
      destructive: true,
    })
    if (accepted) {
      await apply(() => deleteInterest(workspaceId, token, item.id))
    }
  }

  function changeStatus(item: Interest, status: InterestDecision) {
    return apply(() => updateInterest(workspaceId, token, item.id, { status }))
  }

  function renderTopic(item: Interest) {
    return (
      <article
        key={item.id}
        aria-label={item.topic}
        className="space-y-1.5 py-3 text-sm [overflow-wrap:anywhere]"
      >
        <h4 className="font-medium">{item.topic}</h4>
        {item.keywords.length ? (
          <p className="text-xs text-muted-foreground">
            {item.keywords.join(" · ")}
          </p>
        ) : null}
        {item.source_quote ? (
          <div className="space-y-1 text-xs leading-5 text-muted-foreground">
            <p>
              {t("原始依据来自 {count} 次对话", {
                count: item.conversation_count,
              })}
            </p>
            <blockquote className="whitespace-pre-wrap text-foreground/90">
              {item.source_quote}
            </blockquote>
          </div>
        ) : null}
        <div className="flex flex-wrap items-center gap-1">
          {item.status !== "confirmed" ? (
            <Button
              type="button"
              size="sm"
              disabled={busy}
              onClick={() => void changeStatus(item, "confirmed")}
            >
              {t("关注")}
            </Button>
          ) : null}
          {item.status !== "dismissed" ? (
            <>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => void changeStatus(item, "dismissed")}
              >
                {t("不感兴趣")}
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={busy}
                onClick={() =>
                  setEditor({
                    id: item.id,
                    topic: item.topic,
                    keywords: item.keywords.join(", "),
                  })
                }
              >
                {t("编辑")}
              </Button>
            </>
          ) : null}
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="ml-auto text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
            disabled={busy}
            aria-label={t("删除兴趣主题“{topic}”", {
              topic: item.topic,
            })}
            title={t("删除兴趣主题“{topic}”", {
              topic: item.topic,
            })}
            onClick={() => void remove(item)}
          >
            <Trash2Icon className="size-4" />
          </Button>
        </div>
      </article>
    )
  }

  return (
    <>
      <Button
        ref={trigger}
        type="button"
        variant="outline"
        size="sm"
        disabled={busy}
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        {t("兴趣主题")}
        {pending.length ? (
          <span className="rounded bg-muted px-1.5 text-xs tabular-nums">
            {t("{count} 项待确认", { count: pending.length })}
          </span>
        ) : null}
      </Button>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!next) close()
        }}
      >
        <DialogContent
          className="max-w-xl grid-cols-[minmax(0,1fr)] p-4 sm:p-6"
          onCloseAutoFocus={(event) => {
            event.preventDefault()
            trigger.current?.focus()
          }}
        >
          <OperationNotification
            notification={notification}
            onDismiss={() => setNotification(null)}
          />
          <DialogHeader>
            <DialogTitle>
              {editor
                ? editor.id
                  ? t("编辑兴趣主题")
                  : t("添加兴趣主题")
                : t("兴趣主题")}
            </DialogTitle>
            <DialogDescription>
              {t(
                "开启自动记忆后，系统会根据你在项目外对话中明确表达或反复提到的兴趣推荐主题。关注后不会自动推送消息。"
              )}
            </DialogDescription>
          </DialogHeader>
          {editor ? (
            <form className="space-y-4" onSubmit={save}>
              <label className="block space-y-1.5 text-sm font-medium">
                <span>{t("主题名称")}</span>
                <Input
                  autoFocus
                  required
                  disabled={busy}
                  maxLength={80}
                  value={editor.topic}
                  onChange={(event) =>
                    setEditor({ ...editor, topic: event.target.value })
                  }
                />
              </label>
              <label className="block space-y-1.5 text-sm font-medium">
                <span>{t("关键词")}</span>
                <Input
                  aria-describedby={keywordHint}
                  aria-invalid={invalid}
                  disabled={busy}
                  value={editor.keywords}
                  onChange={(event) =>
                    setEditor({ ...editor, keywords: event.target.value })
                  }
                />
              </label>
              <p
                id={keywordHint}
                className={
                  invalid
                    ? "text-xs text-destructive"
                    : "text-xs text-muted-foreground"
                }
              >
                {t("用逗号分隔，最多 6 个关键词，每个不超过 32 个字符。")}
              </p>
              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  disabled={busy}
                  onClick={() => setEditor(null)}
                >
                  {t("取消")}
                </Button>
                <Button
                  type="submit"
                  disabled={busy || invalid || !editor.topic.trim()}
                >
                  {editor.id ? t("保存") : t("添加并关注")}
                </Button>
              </DialogFooter>
            </form>
          ) : (
            <>
              <div className="min-w-0 space-y-3 overflow-y-auto overscroll-contain">
                {!interests.length ? (
                  <p className="py-6 text-center text-sm text-muted-foreground">
                    {t("还没有兴趣主题，可以手动添加。")}
                  </p>
                ) : null}
                {groups.map(({ title, items }) =>
                  items.length ? (
                    <section key={title} aria-label={title}>
                      <h3 className="text-xs font-medium text-muted-foreground">
                        {title}
                      </h3>
                      <div className="divide-y">{items.map(renderTopic)}</div>
                    </section>
                  ) : null
                )}
              </div>
              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  disabled={busy}
                  onClick={close}
                >
                  {pending.length ? t("暂不处理") : t("关闭")}
                </Button>
                <Button
                  type="button"
                  disabled={busy}
                  onClick={() => setEditor({ topic: "", keywords: "" })}
                >
                  <PlusIcon className="size-4" />
                  {t("添加兴趣主题")}
                </Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>
      {confirmDialog}
    </>
  )
}
