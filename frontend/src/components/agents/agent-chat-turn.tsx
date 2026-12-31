"use client"

import * as React from "react"
import { LoaderCircleIcon, PencilIcon, SendIcon, UserIcon } from "lucide-react"

import { RunActionBar } from "@/components/app/run-action-bar"
import { Button } from "@/components/ui/button"
import { CopyButton } from "@/components/ui/copy-button"
import type { TFunction } from "@/i18n"
import type { AgentRun } from "@/lib/api/agents"
import type { ExternalAgentRun } from "@/lib/api/public-agents"
import { getErrorMessage } from "@/lib/errors"
import { builtinSkillDisplayName, withAgentAnswerLinks } from "@/lib/tool-display"
import { RunAttachmentCards } from "./agent-attachment-list"
import { AgentAvatarImage } from "./agent-chat-icon"
import { ChatContextTags } from "./agent-chat-context"
import {
  AgentExecutionProcess,
  isAnswerEvent,
  type InlineToolCalls,
  type ProcessEvent,
} from "./agent-execution-process"
import { AgentQuestions, type AnswerQuestion } from "./agent-questions"
import { AgentAnswer, stripAgentSourceLinks } from "./agent-source-references"
import { AgentSuggestedQuestions } from "./agent-suggested-questions"
import { ConversationSkillButton } from "./conversation-skill-button"
import { MessageTimestamp } from "./message-timestamp"

// Files belong to their answer segment. Inline citations can reference an
// earlier search in the same Run, including one collected from a child.
type AnswerSegment = {
  events: ProcessEvent[]
  visible: ProcessEvent[]
}

type AgentChatTurnProps = (
  | { inConsole: true; run: AgentRun }
  | { inConsole?: false; run: ExternalAgentRun }
) & {
  segments: AnswerSegment[]
  agentId?: string
  workspaceId?: string
  inline: InlineToolCalls
  editDraft: string | null
  canEdit?: boolean
  regenerateDisabled?: boolean
  suggestionsDisabled?: boolean
  isRegenerating: boolean
  isFeedbackPending: boolean
  onStartEdit: (runId: string, question: string) => void
  onCancelEdit: () => void
  onEditDraftChange: (value: string) => void
  onRegenerateRun?: (runId: string, goal?: string) => void
  onRunFeedback?: (runId: string, value: "positive" | "negative" | null) => void
  onAnswer?: AnswerQuestion
  onSelectSuggestion?: (question: string) => void
  t: TFunction
}

export function AgentChatTurn({
  run,
  inConsole,
  agentId,
  workspaceId,
  segments,
  inline,
  editDraft,
  canEdit,
  regenerateDisabled,
  suggestionsDisabled,
  isRegenerating,
  isFeedbackPending,
  onStartEdit,
  onCancelEdit,
  onEditDraftChange,
  onRegenerateRun,
  onRunFeedback,
  onAnswer,
  onSelectSuggestion,
  t,
}: AgentChatTurnProps) {
  const question = inConsole ? run.goal : run.question
  const error = inConsole ? run.last_error : run.error
  const current = segments[segments.length - 1]
  const answerStartedAt = current.events.findLast(isAnswerEvent)?.created_at

  function renderFollowUp(content: string) {
    return (
      <div className="flex flex-col items-end gap-1.5">
        <span className="text-xs text-muted-foreground">{t("后续任务")}</span>
        <div className="max-w-[85%] rounded-2xl rounded-tr-md bg-primary px-4 py-2.5 text-sm break-words whitespace-pre-wrap text-primary-foreground">
          {content}
        </div>
        <CopyButton t={t} value={content} />
      </div>
    )
  }

  function renderReply(
    segment: AnswerSegment,
    content: string,
    completed = false
  ) {
    const { events, visible } = segment
    const answer = content ? withAgentAnswerLinks(content, events, t) : ""
    const succeeded = run.status === "succeeded" && Boolean(content)
    const generating = !completed && run.status === "running" && !run.waiting
    return (
      <div className="flex items-start gap-3">
        <span className="mt-0.5 hidden size-8 shrink-0 items-center justify-center rounded-lg bg-foreground text-background shadow-sm has-data-[slot=nexaflow-bot-avatar]:bg-transparent has-data-[slot=nexaflow-bot-avatar]:shadow-none sm:flex">
          <AgentAvatarImage
            botState={generating ? (content ? "speaking" : "thinking") : "idle"}
          />
        </span>
        <div className="min-w-0 flex-1">
          <div className="rounded-2xl rounded-tl-md border bg-background p-3 shadow-xs sm:p-4">
            <AgentExecutionProcess
              run={run}
              completed={completed}
              events={visible}
              inline={completed ? undefined : inline}
              t={t}
            />
            {!completed && (
              <AgentQuestions
                run={run}
                onAnswer={onAnswer}
                inConsole={inConsole}
                t={t}
              />
            )}
            {!completed && run.status === "failed" && (
              <p className="rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm break-words text-destructive">
                {error
                  ? getErrorMessage(new Error(error), t)
                  : t("回答失败，请稍后重试。")}
                {content && (
                  <span className="block">
                    {t("以下是中断前生成的内容，回答尚未完成。")}
                  </span>
                )}
              </p>
            )}
            {content ? (
              <AgentAnswer
                events={events}
                skillWorkspaceId={
                  succeeded ? (inConsole ? run.workspace_id : workspaceId) : undefined
                }
                requestedBy={inConsole ? run.requested_by_user_id : undefined}
                content={answer}
                sources={run.sources}
                t={t}
                className="text-sm leading-6"
              />
            ) : !completed && run.status === "cancelled" ? (
              <p className="text-sm text-muted-foreground">{t("运行已取消")}</p>
            ) : null}
            {!completed && !!run.used_skills?.length && (
              <p className="mt-2 text-xs leading-5 wrap-anywhere text-muted-foreground">
                {t("使用的技能 · {names}", {
                  names: [...new Set(run.used_skills)]
                    .map((name) => builtinSkillDisplayName(name, t) ?? name)
                    .join(" · "),
                })}
              </p>
            )}
          </div>
          {!completed && (
            <div className="bui-answer-footer" data-ready={succeeded}>
              <div className={answerStartedAt ? "min-h-6" : "min-h-0"}>
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <MessageTimestamp value={answerStartedAt} />
                  {succeeded && (
                    <div className="flex flex-wrap items-center justify-end gap-1">
                      <RunActionBar
                        result={stripAgentSourceLinks(
                          inConsole ? answer : content
                        )}
                        feedback={run.feedback}
                        regenerateDisabled={regenerateDisabled}
                        regenerating={isRegenerating}
                        feedbackPending={isFeedbackPending}
                        onRegenerate={() => onRegenerateRun?.(run.id)}
                        onFeedback={(value) => onRunFeedback?.(run.id, value)}
                        t={t}
                      />
                      <ConversationSkillButton
                        key={run.id}
                        agentId={inConsole ? run.agent_id : agentId}
                        runId={run.id}
                        workspaceId={inConsole ? run.workspace_id : undefined}
                        requestedBy={
                          inConsole ? run.requested_by_user_id : undefined
                        }
                      />
                    </div>
                  )}
                </div>
                {succeeded && onSelectSuggestion && (
                  <AgentSuggestedQuestions
                    questions={run.suggested_questions}
                    onSelect={onSelectSuggestion}
                    disabled={suggestionsDisabled}
                    t={t}
                  />
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    )
  }

  const history: React.ReactNode[] = []
  const pending: React.ReactNode[] = []
  let completedIndex = 0
  for (const input of run.session_inputs ?? []) {
    const followUp = (
      <React.Fragment key={input.input_id}>
        {input.previous_answer &&
          renderReply(segments[completedIndex++], input.previous_answer, true)}
        {renderFollowUp(input.content)}
      </React.Fragment>
    )
    if (input.status !== "applied" && !input.previous_answer) {
      pending.push(followUp)
    } else {
      history.push(followUp)
    }
  }
  const isEditing = editDraft !== null
  return (
    <article className="space-y-4">
      <div className="flex items-start justify-end gap-2">
        <div className="flex max-w-[85%] min-w-0 flex-col items-end gap-1">
          <ChatContextTags context={run} t={t} />
          <RunAttachmentCards
            attachments={run.attachments}
            runId={run.id}
            agentId={inConsole ? run.agent_id : agentId}
            workspaceId={inConsole ? run.workspace_id : undefined}
            t={t}
          />
          {isEditing ? (
            <form
              className="w-full max-w-[min(32rem,100%)] rounded-2xl rounded-tr-md border bg-background p-2 shadow-sm"
              onSubmit={(event) => {
                event.preventDefault()
                const goal = editDraft.trim()
                if (!goal || regenerateDisabled || isRegenerating) {
                  return
                }
                onRegenerateRun?.(run.id, goal)
              }}
            >
              <textarea
                autoFocus
                aria-label={t("编辑消息")}
                className="min-h-20 w-full resize-none bg-transparent px-2 py-1 text-base leading-6 outline-none sm:text-sm"
                maxLength={4000}
                value={editDraft}
                onChange={(event) => onEditDraftChange(event.target.value)}
              />
              <div className="flex justify-end gap-1">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={isRegenerating}
                  onClick={onCancelEdit}
                >
                  {t("取消")}
                </Button>
                <Button
                  type="submit"
                  size="sm"
                  disabled={
                    !editDraft.trim() || regenerateDisabled || isRegenerating
                  }
                >
                  {isRegenerating ? (
                    <LoaderCircleIcon className="animate-spin" />
                  ) : (
                    <SendIcon />
                  )}
                  {t("重新发送")}
                </Button>
              </div>
            </form>
          ) : question ? (
            <div className="rounded-2xl rounded-tr-md bg-primary px-4 py-2.5 text-sm leading-6 [overflow-wrap:anywhere] break-words whitespace-pre-wrap text-primary-foreground">
              {question}
            </div>
          ) : null}
          <div className="flex items-start gap-1">
            {question && <CopyButton t={t} value={question} />}
            {canEdit && !isEditing ? (
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                className="text-muted-foreground"
                aria-label={t("编辑消息")}
                title={t("编辑消息")}
                disabled={regenerateDisabled || isRegenerating}
                onClick={() => onStartEdit(run.id, question)}
              >
                <PencilIcon />
              </Button>
            ) : null}
          </div>
        </div>
        <span className="hidden size-8 shrink-0 items-center justify-center rounded-full bg-foreground text-background sm:flex">
          <UserIcon className="size-3.5" />
        </span>
      </div>

      {history}
      {renderReply(current, run.result)}
      {pending}
    </article>
  )
}
