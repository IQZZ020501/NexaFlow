"use client"

import * as React from "react"
import {
  ArrowLeftIcon,
  ArrowUpIcon,
  HistoryIcon,
  LoaderCircleIcon,
  MessageCircleIcon,
  PaperclipIcon,
  SquareIcon,
  SquarePenIcon,
} from "lucide-react"

import {
  AgentAttachmentList,
  appendAttachmentFiles,
  RunAttachmentCards,
} from "@/components/agents/agent-attachment-list"
import { AgentAnswer } from "@/components/agents/agent-source-references"
import { RunWaitingNotice } from "@/components/agents/run-waiting-notice"
import { MarkdownContent } from "@/components/knowledge/markdown-content"
import { Button } from "@/components/ui/button"
import { AgentAvatarImage } from "@/components/agents/agent-chat-icon"
import { IconButton } from "@/components/ui/icon-button"
import { chatAccentStyle } from "@/lib/embed-color"
import { WorkflowRuntimeForm } from "@/components/workflows/workflow-runtime-form"
import { useLanguage } from "@/contexts/language-provider"
import {
  embedClient,
  type EmbedPolicy,
  type EmbedRun,
  type EmbedSession,
} from "@/lib/api/embed-chat"
import { ApiError } from "@/lib/api-client"
import { workflowSpeechText } from "@/lib/browser-tts"
import { getErrorMessage } from "@/lib/errors"
import {
  acceptedUploadExtensions,
  AGENT_FILE_UPLOAD_SETTING,
} from "@/lib/interaction-config"
import { isTerminalRunStatus } from "@/lib/run-state"
import { useAutoFollowScroll } from "@/lib/use-auto-follow-scroll"
import { useVisualViewportShellStyle } from "@/lib/visual-viewport"

function questionFor(run: EmbedRun) {
  return "question" in run
    ? run.question
    : typeof run.inputs.question === "string"
      ? run.inputs.question
      : ""
}

function Message({ run }: { run: EmbedRun }) {
  const { t } = useLanguage()
  const result = "result" in run ? run.result : workflowSpeechText(run.outputs)
  return (
    <div className="grid min-w-0 grid-cols-1 gap-3 [overflow-wrap:anywhere]">
      <div className="grid min-w-0 justify-items-end gap-1.5">
        <p className="max-w-[85%] rounded-2xl rounded-br-md bg-muted px-3 py-2 whitespace-pre-wrap">
          {questionFor(run)}
        </p>
        <RunAttachmentCards
          attachments={"inputs" in run ? run.inputs.files : run.attachments}
          t={t}
        />
      </div>
      {run.status === "failed" ? (
        <p className="text-destructive">{t("回答失败，请稍后重试。")}</p>
      ) : run.status === "cancelled" ? (
        <p className="text-muted-foreground">{t("已取消")}</p>
      ) : run.status === "succeeded" ? (
        !result || ("outputs" in run && result === "{}") ? (
          <p className="text-muted-foreground">{t("已完成")}</p>
        ) : "result" in run ? (
          <AgentAnswer content={result} sources={run.sources} t={t} />
        ) : (
          <MarkdownContent content={result} />
        )
      ) : run.waiting ? (
        <RunWaitingNotice waiting={run.waiting} />
      ) : !("pending_form" in run && run.pending_form) ? (
        <p
          role="status"
          className="flex items-center gap-2 text-muted-foreground"
        >
          <LoaderCircleIcon className="size-4 animate-spin" />
          {t(run.status === "queued" ? "排队中" : "正在生成回答")}
        </p>
      ) : null}
    </div>
  )
}

export function EmbedConversation({
  applicationId,
  policy,
  session,
  color,
  onExpired,
}: {
  applicationId: string
  policy: EmbedPolicy
  session: EmbedSession
  color?: string
  onExpired: () => void
}) {
  const { t } = useLanguage()
  const { token, profile, app_type } = session
  const config = profile.interaction_config
  const appearance = app_type === "agent" ? config.appearance : undefined
  const uploads =
    policy.allow_uploads && (app_type === "agent" || config.file_upload)
  const client = React.useMemo(
    () => embedClient(applicationId, token),
    [applicationId, token]
  )
  const [runs, setRuns] = React.useState<EmbedRun[]>([])
  const [history, setHistory] = React.useState<EmbedRun[] | null>(null)
  const [question, setQuestion] = React.useState("")
  const [files, setFiles] = React.useState<File[]>([])
  const [error, setError] = React.useState("")
  const [busy, setBusy] = React.useState(false)
  const fileInput = React.useRef<HTMLInputElement>(null)
  const request = React.useRef<AbortController | null>(null)
  const last = runs.at(-1)
  const active = last && !isTerminalRunStatus(last.status) ? last : null
  const form = active && "pending_form" in active ? active.pending_form : null
  const locked = busy || Boolean(active)
  const viewportStyle = useVisualViewportShellStyle()
  const { scrollRef, followOutput } = useAutoFollowScroll({
    content: runs,
    resetKey: last?.conversation_id ?? "",
    enabled: !history,
  })

  const fail = React.useCallback(
    (reason: unknown) => {
      if (reason instanceof ApiError && [401, 404].includes(reason.status)) {
        onExpired()
      } else {
        setError(getErrorMessage(reason, t))
      }
    },
    [onExpired, t]
  )

  React.useEffect(() => () => request.current?.abort(), [])

  // Only one poll may be outstanding. A cancel or form submission fences late reads.
  React.useEffect(() => {
    if (!active || form || busy || error) return
    const controller = new AbortController()
    const { signal } = controller
    const timer = window.setTimeout(() => {
      void client.get(active.id, signal).then(
        (run) => {
          if (!signal.aborted) {
            setRuns((items) =>
              items.at(-1) === active ? [...items.slice(0, -1), run] : items
            )
          }
        },
        (reason) => {
          if (!signal.aborted) fail(reason)
        }
      )
    }, 1200)
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [active, busy, client, error, fail, form])

  async function perform(action: (signal: AbortSignal) => Promise<void>) {
    if (request.current) return
    const controller = new AbortController()
    request.current = controller
    setBusy(true)
    setError("")
    try {
      await action(controller.signal)
    } catch (reason) {
      if (!controller.signal.aborted) fail(reason)
    } finally {
      request.current = null
      setBusy(false)
    }
  }

  function selectRuns(items: EmbedRun[]) {
    setRuns(items)
    setHistory(null)
    setQuestion("")
    setFiles([])
    setError("")
  }

  function openHistory() {
    if (history) {
      setHistory(null)
      setError("")
      return
    }
    void perform(async (signal) => {
      const items = await client.list(signal)
      const seen = new Set<string>()
      setHistory(
        items.filter(({ conversation_id: id }) => {
          if (seen.has(id)) return false
          seen.add(id)
          return true
        })
      )
    })
  }

  function send(event: React.FormEvent) {
    event.preventDefault()
    const text = question.trim()
    if (locked || !text) return
    void perform(async (signal) => {
      const run = await client.send(
        text,
        last?.conversation_id ?? null,
        files,
        signal
      )
      setRuns([...runs, run])
      setQuestion("")
      setFiles([])
      followOutput()
    })
  }

  function updateActive(data?: Record<string, unknown>) {
    if (!active) return Promise.resolve()
    return perform(async (signal) => {
      const run =
        data && form
          ? await client.submitForm(
              active.id,
              form.runtime_node_id,
              data,
              signal
            )
          : await client.cancel(active.id, signal)
      setRuns([...runs.slice(0, -1), run])
    })
  }

  return (
    <section
      className="flex min-h-0 flex-1 flex-col"
      style={{ ...viewportStyle, ...chatAccentStyle(color ?? appearance?.primary_color) }}
    >
      <header className="flex shrink-0 items-center gap-2 border-b px-3 py-2">
        <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-primary text-primary-foreground">
          {profile.avatar_data ? (
            <AgentAvatarImage src={profile.avatar_data} />
          ) : (
            <MessageCircleIcon className="size-4" />
          )}
        </span>
        <h1 className="min-w-0 flex-1 truncate font-semibold">
          {history ? t("历史记录") : profile.name}
        </h1>
        {policy.show_history && (
          <IconButton
            label={t(history ? "返回" : "打开历史记录")}
            disabled={locked}
            onClick={openHistory}
          >
            {history ? <ArrowLeftIcon /> : <HistoryIcon />}
          </IconButton>
        )}
        <IconButton
          label={t("新建对话")}
          disabled={locked}
          onClick={() => selectRuns([])}
        >
          <SquarePenIcon />
        </IconButton>
      </header>
      {history ? (
        <div className="min-h-0 flex-1 overflow-y-auto p-3">
          {!history.length && (
            <p className="p-3 text-center text-muted-foreground">
              {t("暂无历史记录")}
            </p>
          )}
          {history.map((item) => (
            <Button
              key={item.conversation_id}
              className="w-full justify-start"
              variant="ghost"
              disabled={busy}
              onClick={() =>
                void perform(async (signal) => {
                  const items = await client.list(signal, item.conversation_id)
                  selectRuns(items.reverse())
                })
              }
            >
              <span className="truncate">
                {questionFor(item) || t("未提供问题")}
              </span>
            </Button>
          ))}
        </div>
      ) : (
        <div
          ref={scrollRef}
          role="log"
          aria-label={t("对话记录")}
          className="min-h-0 flex-1 overflow-auto p-4"
        >
          <div className="mx-auto grid max-w-3xl grid-cols-1 gap-6">
            {!runs.length && (
              <p className="w-fit max-w-full rounded-2xl rounded-tl-md bg-muted px-3 py-2 [overflow-wrap:anywhere] whitespace-pre-wrap">
                {appearance?.welcome_message ||
                  (app_type === "workflow" && config.prologue) ||
                  profile.description ||
                  t("你好！有什么可以帮你？")}
              </p>
            )}
            {runs.map((run) => (
              <Message key={run.id} run={run} />
            ))}
            {form && (
              <WorkflowRuntimeForm
                key={form.runtime_node_id}
                form={form}
                submitting={busy}
                onSubmit={updateActive}
              />
            )}
          </div>
        </div>
      )}
      {error && (
        <div
          role="alert"
          className="flex max-h-28 shrink-0 items-center justify-between gap-2 overflow-auto px-3 py-2 text-xs text-destructive"
        >
          <span className="[overflow-wrap:anywhere]">{error}</span>
          {active && !form && (
            <Button size="sm" variant="outline" onClick={() => setError("")}>
              {t("重试")}
            </Button>
          )}
        </div>
      )}
      {!history && (
        <form
          className="mx-auto w-full max-w-3xl shrink-0 p-3 pt-1"
          onSubmit={send}
        >
          <div className="rounded-2xl border border-input bg-background p-1.5 shadow-xs focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/20">
            <AgentAttachmentList
              files={files}
              onRemove={(index) =>
                !locked && setFiles(files.filter((_, i) => i !== index))
              }
              t={t}
            />
            <div className="flex items-end gap-1">
              {uploads && (
                <>
                  <input
                    type="file"
                    className="hidden"
                    multiple
                    ref={fileInput}
                    aria-label={t("选择文件")}
                    accept={acceptedUploadExtensions(
                      app_type === "agent"
                        ? AGENT_FILE_UPLOAD_SETTING.file_upload_type
                        : config.file_upload_setting.file_upload_type
                    )
                      ?.split(",")
                      .filter((extension) => extension !== ".zip")
                      .join(",")}
                    disabled={locked}
                    onChange={(event) => {
                      const selected = Array.from(event.target.files ?? [])
                      event.target.value = ""
                      if (
                        selected.some(
                          (file) =>
                            file.webkitRelativePath || /\.zip$/i.test(file.name)
                        )
                      ) {
                        setError(t("不支持上传文件夹或 ZIP 文件。"))
                        return
                      }
                      setError("")
                      setFiles(appendAttachmentFiles(files, selected))
                    }}
                  />
                  <IconButton
                    label={t("添加附件")}
                    disabled={locked}
                    onClick={() => fileInput.current?.click()}
                  >
                    <PaperclipIcon />
                  </IconButton>
                </>
              )}
              <textarea
                className="field-sizing-content max-h-32 min-h-9 min-w-0 flex-1 resize-none bg-transparent px-2 py-1.5 text-base leading-6 outline-none placeholder:text-muted-foreground sm:text-sm"
                aria-label={t("请输入问题")}
                placeholder={config.user_input_title || t("请输入问题")}
                maxLength={4000}
                rows={1}
                enterKeyHint="send"
                value={question}
                disabled={locked}
                onChange={(event) => setQuestion(event.target.value)}
                onKeyDown={(event) => {
                  if (
                    event.key === "Enter" &&
                    !event.shiftKey &&
                    !event.nativeEvent.isComposing
                  ) {
                    event.preventDefault()
                    event.currentTarget.form?.requestSubmit()
                  }
                }}
              />
              {active ? (
                <Button
                  type="button"
                  size="icon"
                  className="rounded-full"
                  aria-label={t("停止生成")}
                  title={t("停止生成")}
                  disabled={busy}
                  onClick={() => void updateActive()}
                >
                  <SquareIcon className="size-3 fill-current" />
                </Button>
              ) : (
                <Button
                  type="submit"
                  size="icon"
                  className="rounded-full"
                  aria-label={t("发送问题")}
                  title={t("发送问题")}
                  disabled={busy || !question.trim()}
                >
                  {busy ? (
                    <LoaderCircleIcon className="animate-spin" />
                  ) : (
                    <ArrowUpIcon />
                  )}
                </Button>
              )}
            </div>
          </div>
        </form>
      )}
    </section>
  )
}
