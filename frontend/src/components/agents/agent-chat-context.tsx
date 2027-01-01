"use client"

import * as React from "react"
import { MessagesSquareIcon, XIcon } from "lucide-react"

import { KnowledgeIcon } from "@/components/knowledge/knowledge-icon"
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
import type { TFunction } from "@/i18n"
import {
  listChatConversations,
  listChatKnowledgeBases,
  type AgentChatContext,
} from "@/lib/api/agents"
import {
  listPublicChatKnowledgeBases,
  type PublicAgentConversation,
} from "@/lib/api/public-agents"
import type { AccessToken } from "@/lib/api-client"
import { getErrorMessage } from "@/lib/errors"

export type ChatContextTarget = {
  agentId: string
  token: AccessToken
  conversationId?: string | null
} & (
  | { workspaceId: string; conversations?: never }
  | { workspaceId?: never; conversations: PublicAgentConversation[] }
)

type Choice = { id: string; name: string }
type OnChange = (context?: AgentChatContext) => void

function updateContext(context: AgentChatContext, onChange: OnChange) {
  onChange(
    context.knowledge_scope || context.conversation_references?.length
      ? context
      : undefined
  )
}

export function ChatContextTags({
  context,
  onChange,
  t,
}: {
  context: AgentChatContext
  onChange?: OnChange
  t: TFunction
}) {
  const { knowledge_scope: scope, conversation_references: references } =
    context
  if (!scope && !references?.length) return null
  function tag(name: string, remove: AgentChatContext, id?: string) {
    const Icon = id ? MessagesSquareIcon : KnowledgeIcon
    return (
      <span
        key={id}
        className="inline-flex min-h-7 max-w-full items-center gap-1.5 rounded-lg border bg-muted/50 px-2 text-xs text-muted-foreground"
      >
        <Icon className="size-3.5 shrink-0" />
        <span title={name} className={onChange ? "truncate" : "wrap-anywhere"}>
          {name}
        </span>
        {onChange && (
          <button
            type="button"
            className="-mr-1 inline-flex size-6 shrink-0 items-center justify-center rounded-md hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring max-sm:size-10"
            aria-label={t("移除 {name}", { name })}
            title={t("移除 {name}", { name })}
            onClick={() => updateContext(remove, onChange)}
          >
            <XIcon className="size-3.5" />
          </button>
        )}
      </span>
    )
  }
  return (
    <div
      className={`flex max-w-full flex-wrap gap-1.5 py-1 ${onChange ? "" : "justify-end"}`}
    >
      {scope &&
        tag(
          scope.length
            ? t("知识库 · {names}", {
                names: scope.map((item) => item.name).join(" · "),
              })
            : t("本轮不检索知识库"),
          { conversation_references: references }
        )}
      {references?.map(({ conversation_id, title }) =>
        tag(
          t("引用 · {title}", { title: title || t("新对话") }),
          {
            knowledge_scope: scope,
            conversation_references: references.filter(
              (item) => item.conversation_id !== conversation_id
            ),
          },
          conversation_id
        )
      )}
    </div>
  )
}

async function loadChoices(
  kind: "knowledge" | "conversation",
  target: ChatContextTarget,
  signal: AbortSignal
): Promise<Choice[]> {
  const { agentId, token, workspaceId, conversations } = target
  if (kind === "knowledge") {
    return conversations
      ? listPublicChatKnowledgeBases(agentId, token, signal)
      : listChatKnowledgeBases(token, workspaceId, agentId, signal)
  }
  const items = conversations
    ? conversations
        .filter(
          (item) =>
            item.status === "succeeded" &&
            !/^(wx|fs):/.test(item.conversation_id)
        )
        .map((item) => ({
          conversation_id: item.conversation_id,
          title: item.title || item.question.slice(0, 120),
        }))
    : await listChatConversations(token, workspaceId, agentId, signal)
  return items
    .filter((item) => item.conversation_id !== target.conversationId)
    .map((item) => ({ id: item.conversation_id, name: item.title }))
}

export function AgentChatContextPicker({
  kind,
  target,
  context,
  onChange,
  onClose,
  returnFocus,
  t,
}: {
  kind: "knowledge" | "conversation"
  target: ChatContextTarget
  context?: AgentChatContext
  onChange: OnChange
  onClose: () => void
  returnFocus: () => void
  t: TFunction
}) {
  const knowledge = kind === "knowledge"
  const scope = context?.knowledge_scope
  const [mode, setMode] = React.useState<"all" | "selected" | "off">(
    !knowledge || scope?.length ? "selected" : scope ? "off" : "all"
  )
  const [selected, setSelected] = React.useState(() =>
    knowledge
      ? (scope?.map((item) => item.id) ?? [])
      : (context?.conversation_references?.map(
          (item) => item.conversation_id
        ) ?? [])
  )
  const [items, setItems] = React.useState<Choice[]>()
  const [search, setSearch] = React.useState("")
  const [error, setError] = React.useState("")
  const [attempt, retry] = React.useReducer((value) => value + 1, 0)
  const modeName = React.useId()
  React.useEffect(() => {
    const controller = new AbortController()
    loadChoices(kind, target, controller.signal)
      .then((choices) => {
        if (!controller.signal.aborted) setItems(choices)
      })
      .catch((reason) => {
        if (!controller.signal.aborted) setError(getErrorMessage(reason, t))
      })
    return () => controller.abort()
  }, [target, kind, attempt, t])

  const choices = items?.filter((item) => selected.includes(item.id)) ?? []
  const results = items?.filter((item) =>
    item.name.toLowerCase().includes(search.trim().toLowerCase())
  )
  const stale = mode === "selected" && items && choices.length < selected.length
  function apply() {
    if (knowledge) {
      updateContext(
        {
          ...context,
          knowledge_scope:
            mode === "all" ? undefined : mode === "off" ? [] : choices,
        },
        onChange
      )
    } else {
      updateContext(
        {
          ...context,
          conversation_references: choices.map((item) => ({
            conversation_id: item.id,
            title: item.name,
          })),
        },
        onChange
      )
    }
    onClose()
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <DialogContent
        className="flex min-w-0 flex-col gap-3 rounded-2xl p-4"
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          returnFocus()
        }}
      >
        <DialogHeader>
          <DialogTitle className="text-base">
            {t(knowledge ? "本轮知识库" : "引用对话")}
          </DialogTitle>
          <DialogDescription className="text-xs leading-5">
            {t(
              knowledge
                ? "仅对下一条消息生效。发送后恢复 Agent 的默认检索范围。"
                : "仅本轮可读取所选对话中最近 20 轮成功问答的文本，最多选择 3 个对话。"
            )}
          </DialogDescription>
        </DialogHeader>
        {knowledge && (
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
            {(["all", "selected", "off"] as const).map((value) => (
              <label
                key={value}
                className="flex min-h-9 cursor-pointer items-center gap-1.5"
              >
                <input
                  className="size-4 accent-primary"
                  type="radio"
                  name={modeName}
                  checked={mode === value}
                  onChange={() => setMode(value)}
                />
                {t(
                  value === "all"
                    ? "全部"
                    : value === "off"
                      ? "关闭"
                      : "指定知识库"
                )}
              </label>
            ))}
          </div>
        )}
        {mode === "selected" && (
          <>
            {!!items?.length && (
              <Input
                type="search"
                className="shrink-0 max-sm:text-base"
                aria-label={t(knowledge ? "按名称搜索" : "搜索历史记录")}
                placeholder={t(knowledge ? "按名称搜索" : "搜索历史记录")}
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
            )}
            {stale && (
              <p role="alert" className="text-xs text-destructive">
                {t(
                  knowledge
                    ? "所选知识库不可用，请重新选择。"
                    : "引用的对话不可用，请重新选择或移除引用。"
                )}
              </p>
            )}
            <div className="max-h-[42dvh] min-h-12 overflow-y-auto overscroll-contain text-sm">
              {error ? (
                <div
                  role="alert"
                  className="flex items-center justify-between gap-2 text-destructive"
                >
                  {error}
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => {
                      setError("")
                      retry()
                    }}
                  >
                    {t("重试")}
                  </Button>
                </div>
              ) : !results ? (
                <p role="status">{t("正在加载")}</p>
              ) : !results.length ? (
                <p className="py-2 text-muted-foreground">
                  {t(
                    search.trim()
                      ? knowledge
                        ? "没有匹配的知识库"
                        : "没有匹配的对话"
                      : knowledge
                        ? "暂无可用知识库"
                        : "暂无可引用的对话"
                  )}
                </p>
              ) : (
                results.map(({ id, name }) => {
                  const checked = selected.includes(id)
                  return (
                    <label
                      key={id}
                      className="flex min-h-10 cursor-pointer items-center gap-2 rounded-lg px-2 py-2 hover:bg-muted has-checked:bg-muted/60 has-disabled:cursor-default has-disabled:opacity-50"
                    >
                      <input
                        className="size-4 shrink-0 accent-primary"
                        type="checkbox"
                        checked={checked}
                        disabled={!knowledge && !checked && choices.length >= 3}
                        onChange={() => {
                          const ids = choices.map((item) => item.id)
                          setSelected(
                            checked
                              ? ids.filter((key) => key !== id)
                              : [...ids, id]
                          )
                        }}
                      />
                      <span className="min-w-0 wrap-anywhere">
                        {name || t("新对话")}
                      </span>
                    </label>
                  )
                })
              )}
            </div>
          </>
        )}
        <DialogFooter className="flex-row justify-end">
          {mode === "selected" && (
            <span
              role="status"
              className="mr-auto self-center text-xs text-muted-foreground"
            >
              {t("已选择 {count} 项", { count: choices.length })}
            </span>
          )}
          <Button type="button" variant="outline" onClick={onClose}>
            {t("取消")}
          </Button>
          <Button
            type="button"
            disabled={
              mode === "selected" &&
              (!items || !!error || stale || (knowledge && !choices.length))
            }
            onClick={apply}
          >
            {t("确认")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
