"use client"

import * as React from "react"
import { CheckIcon, CircleCheckIcon, LoaderCircleIcon } from "lucide-react"
import { IntegrationQuestion } from "./integration-question"
import { AgentToolCallRow } from "./agent-tool-call-row"
import { BuiltinToolIcon } from "@/components/tools/builtin-tool-icon"
import { Button } from "@/components/ui/button"
import type { TFunction } from "@/i18n"
import {
  mergeAgentQuestion,
  pendingQuestion,
  type QuestionRun,
} from "@/lib/agent-questions"
import type { AgentQuestion, AgentRun } from "@/lib/api/agents"
import { ApiError } from "@/lib/api-client"
import { integrationName } from "@/lib/integrations"
import { useEventCallback } from "@/lib/use-event-callback"

const MAX_ANSWER_LENGTH = 4000

export type AnswerQuestion = (
  runId: string,
  questionId: string,
  answer: string,
  connectionGeneration?: number
) => Promise<void>

export function useAgentQuestions<T extends QuestionRun>(
  runs: T[],
  setRuns: React.Dispatch<React.SetStateAction<T[]>>,
  busyRef: React.RefObject<boolean>,
  composer: React.RefObject<{
    clearMatchingDraft: (value: string) => void
  } | null>,
  submit: (
    runId: string,
    questionId: string,
    answer: string,
    connectionGeneration?: number
  ) => Promise<AgentQuestion> | undefined,
  onError: (error: unknown) => void
) {
  const waiting = runs.find((run) => pendingQuestion(run))
  const isCurrent = useEventCallback((id: string) =>
    runs.some((run) => run.id === id)
  )
  const answerQuestion = useEventCallback(
    async (
      runId: string,
      questionId: string,
      answer: string,
      connectionGeneration?: number,
      fromComposer = false
    ) => {
      const run = runs.find((item) => item.id === runId)
      const pending = run && pendingQuestion(run)
      if (
        !pending ||
        pending.id !== questionId ||
        (pending.integration &&
          (fromComposer || (answer !== "connect" && answer !== "cancel"))) ||
        !answer.trim() ||
        busyRef.current
      )
        return
      busyRef.current = true
      try {
        const receipt = await submit(
          runId,
          questionId,
          answer.trim(),
          connectionGeneration
        )
        if (!receipt || !isCurrent(runId)) return
        setRuns((current) => mergeAgentQuestion(current, runId, receipt))
        if (fromComposer) composer.current?.clearMatchingDraft(answer.trim())
      } catch (error) {
        // Let the consent card reload an account changed in another tab.
        if (
          pending.integration &&
          error instanceof ApiError &&
          error.status === 409
        )
          throw error
        if (isCurrent(runId)) onError(error)
      } finally {
        busyRef.current = false
      }
    }
  )
  function answerDraft(draft?: string) {
    const question = waiting && pendingQuestion(waiting)
    if (waiting && question)
      void answerQuestion(waiting.id, question.id, draft ?? "", undefined, true)
  }
  return { waiting, answerDraft, answerQuestion }
}

function QuestionForm({
  question,
  onSubmit,
  t,
}: {
  question: AgentQuestion
  onSubmit: (answer: string) => Promise<void>
  t: TFunction
}) {
  const [selected, setSelected] = React.useState<string[]>([])
  const [text, setText] = React.useState("")
  const [submitting, setSubmitting] = React.useState(false)
  const choices = question.options
    .filter((option) => selected.includes(option))
    .join("\n")
  const answer = [choices, text.trim()].filter(Boolean).join("\n\n")
  const tooLong = Array.from(answer).length > MAX_ANSWER_LENGTH
  const canSubmit = !!answer && !tooLong && !submitting
  const inputLabel = t("输入你的想法")
  const errorId = React.useId()

  function toggleOption(option: string) {
    setSelected((current) =>
      current.includes(option)
        ? current.filter((value) => value !== option)
        : [...current, option]
    )
  }

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!canSubmit) return
    setSubmitting(true)
    try {
      await onSubmit(answer)
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <form className="w-full max-w-xl" onSubmit={handleSubmit}>
      <fieldset className="min-w-0" disabled={submitting}>
        <legend className="max-w-full text-sm leading-5 font-medium text-pretty whitespace-pre-wrap">
          {question.question}
        </legend>
        {question.options.length > 0 && (
          <div className="mt-2 grid gap-0.5">
            {question.options.map((option, index) => (
              <label
                key={option}
                className="relative flex cursor-pointer items-start gap-2 rounded-lg border border-transparent px-2 py-1.5 text-[13px] leading-5 transition-colors hover:bg-muted/60 has-checked:border-primary/25 has-checked:bg-primary/5 has-focus-visible:ring-2 has-focus-visible:ring-ring has-disabled:cursor-default has-disabled:opacity-60 motion-reduce:transition-none max-sm:min-h-11 max-sm:py-2.5"
              >
                <input
                  type="checkbox"
                  name="answer"
                  value={option}
                  aria-label={t("{number}、{option}", {
                    number: index + 1,
                    option,
                  })}
                  checked={selected.includes(option)}
                  onChange={() => toggleOption(option)}
                  className="peer sr-only"
                />
                <span
                  aria-hidden="true"
                  className="mt-px grid size-4.5 shrink-0 place-items-center rounded-sm border bg-muted/50 text-[11px] leading-none font-medium text-muted-foreground tabular-nums peer-checked:border-primary peer-checked:bg-primary peer-checked:text-primary-foreground"
                >
                  {index + 1}
                </span>
                <span className="min-w-0 flex-1 whitespace-pre-wrap">
                  {option}
                </span>
                <CheckIcon
                  aria-hidden="true"
                  strokeWidth={2.5}
                  className="mt-0.75 size-3.5 shrink-0 text-primary opacity-0 peer-checked:opacity-100"
                />
              </label>
            ))}
          </div>
        )}
        <div className="mt-2 rounded-xl border border-input bg-muted/20 p-1.5 shadow-xs focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/30 has-aria-invalid:border-destructive">
          <textarea
            rows={2}
            aria-label={inputLabel}
            placeholder={
              question.options.length > 1 && selected.length === 0
                ? t("可多选，也可输入你的想法")
                : inputLabel
            }
            value={text}
            onChange={(event) => setText(event.target.value)}
            aria-invalid={tooLong}
            aria-describedby={tooLong ? errorId : undefined}
            className="block field-sizing-content max-h-36 min-h-10 w-full resize-none bg-transparent px-1.5 py-1 text-base leading-5 outline-none placeholder:text-[13px] placeholder:text-muted-foreground disabled:opacity-50 sm:min-h-7 sm:text-[13px]"
          />
          <div className="mt-0.5 flex flex-wrap items-center gap-2">
            {selected.length > 0 && (
              <span className="pl-1.5 text-xs text-muted-foreground tabular-nums">
                {t("已选择 {count} 项", { count: selected.length })}
              </span>
            )}
            <Button
              type="submit"
              size="sm"
              className="ml-auto"
              disabled={!canSubmit}
              aria-busy={submitting}
            >
              {submitting && (
                <LoaderCircleIcon
                  aria-hidden="true"
                  className="animate-spin motion-reduce:animate-none"
                />
              )}
              {t("提交回答")}
            </Button>
          </div>
        </div>
        {tooLong && (
          <p
            id={errorId}
            role="alert"
            className="mt-1.5 text-xs text-destructive"
          >
            {t("回答最多 {value} 个字符（含所选项）", {
              value: MAX_ANSWER_LENGTH,
            })}
          </p>
        )}
      </fieldset>
    </form>
  )
}

export function AnsweredQuestionStep({
  question,
  t,
}: {
  question: AgentQuestion
  t: TFunction
}) {
  if (!question.answer) return null
  const provider = question.integration
  const prompt = provider
    ? t(
        question.operations?.length
          ? "允许此 Agent 使用你的{name}吗？"
          : "允许本次任务使用{name}吗？",
        { name: t(integrationName(provider)) }
      )
    : question.question
  const answer = provider
    ? t(question.answer === "connect" ? "已允许使用{name}" : "已跳过{name}", {
        name: t(integrationName(provider)),
      })
    : question.answer
  return (
    <AgentToolCallRow
      title={
        provider
          ? answer
          : t("已回答 · {answer}", { answer: answer.replace(/\s+/g, " ") })
      }
      icon={
        <BuiltinToolIcon
          inProcess
          functionName={provider ? "connect_integration" : "ask_user"}
          provider={provider}
        />
      }
      statusIcon={<CircleCheckIcon className="size-3.5" aria-hidden="true" />}
    >
      {() => (
        <div className="space-y-1 [overflow-wrap:anywhere] whitespace-pre-wrap">
          <p>{prompt}</p>
          <p className="font-medium text-foreground">{answer}</p>
        </div>
      )}
    </AgentToolCallRow>
  )
}

export function AgentQuestions({
  run,
  onAnswer,
  inConsole = false,
  t,
}: {
  run: QuestionRun &
    Partial<Pick<AgentRun, "workspace_id" | "requested_by_user_id">>
  inConsole?: boolean
  onAnswer?: AnswerQuestion
  t: TFunction
}) {
  const pending = pendingQuestion(run)
  if (!pending) return null
  if (pending.integration) {
    // Older console questions only carry the Run's identity. A shared
    // Agent must name the signed-in consumer, never the publisher.
    const workspaceId = inConsole ? run.workspace_id : pending.workspace_id
    const ownerId = inConsole ? run.requested_by_user_id : pending.consumer_id
    if (
      !onAnswer ||
      !workspaceId ||
      !ownerId ||
      (pending.workspace_id && pending.workspace_id !== workspaceId) ||
      (pending.consumer_id && pending.consumer_id !== ownerId) ||
      ((!inConsole || pending.integration === "mailbox") &&
        !pending.operations?.length)
    )
      return null
    return (
      <IntegrationQuestion
        key={JSON.stringify([
          workspaceId,
          ownerId,
          run.id,
          pending.id,
          pending.integration,
        ])}
        workspaceId={workspaceId}
        ownerId={ownerId}
        inConsole={inConsole}
        provider={pending.integration}
        operations={pending.operations}
        onSubmit={(...decision) => onAnswer(run.id, pending.id, ...decision)}
        t={t}
      />
    )
  }
  return (
    <div
      className="mb-3 text-sm leading-6 [overflow-wrap:anywhere]"
      aria-live="polite"
    >
      {onAnswer ? (
        <QuestionForm
          key={pending.id}
          question={pending}
          onSubmit={(answer) => onAnswer(run.id, pending.id, answer)}
          t={t}
        />
      ) : (
        <div className="space-y-2">
          <p className="whitespace-pre-wrap">{pending.question}</p>
          <p className="text-xs text-muted-foreground">{t("等待回答")}</p>
        </div>
      )}
    </div>
  )
}
