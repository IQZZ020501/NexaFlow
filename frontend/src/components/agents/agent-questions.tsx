"use client"

import * as React from "react"
import { CircleCheckIcon, LoaderCircleIcon } from "lucide-react"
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
import { integrationName } from "@/lib/integrations"
import { useEventCallback } from "@/lib/use-event-callback"

export type AnswerQuestion = (
  runId: string,
  questionId: string,
  answer: string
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
    answer: string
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
        const receipt = await submit(runId, questionId, answer.trim())
        if (!receipt || !isCurrent(runId)) return
        setRuns((current) => mergeAgentQuestion(current, runId, receipt))
        if (fromComposer) composer.current?.clearMatchingDraft(answer.trim())
      } catch (error) {
        if (isCurrent(runId)) onError(error)
      } finally {
        busyRef.current = false
      }
    }
  )
  function answerDraft(draft?: string) {
    const question = waiting && pendingQuestion(waiting)
    if (waiting && question)
      void answerQuestion(waiting.id, question.id, draft ?? "", true)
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
  const [selected, setSelected] = React.useState("")
  const [submitting, setSubmitting] = React.useState(false)

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!selected || submitting) return
    setSubmitting(true)
    try {
      await onSubmit(selected)
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <form className="max-w-lg" onSubmit={handleSubmit}>
      <fieldset className="min-w-0" disabled={submitting}>
        <legend className="max-w-full font-medium whitespace-pre-wrap">
          {question.question}
        </legend>
        <div className="mt-3 divide-y overflow-hidden rounded-lg border">
          {question.options.map((option) => (
            <label
              key={option}
              className="flex cursor-pointer items-start gap-2.5 px-3 py-2 hover:bg-muted/50 has-checked:bg-primary/5 has-disabled:cursor-default max-sm:min-h-11"
            >
              <input
                type="radio"
                name="answer"
                value={option}
                required
                checked={selected === option}
                onChange={() => setSelected(option)}
                className="mt-1 size-4 shrink-0 accent-primary"
              />
              <span className="min-w-0 whitespace-pre-wrap">{option}</span>
            </label>
          ))}
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <span className="text-xs text-muted-foreground">
            {t("也可以在下方输入回答")}
          </span>
          <Button
            type="submit"
            size="sm"
            className="ml-auto"
            disabled={!selected || submitting}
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
    ? t("允许本次任务使用{name}吗？", { name: t(integrationName(provider)) })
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
          functionName={provider ? "connect_integration" : "ask_user"}
          provider={provider}
          className="size-3.5"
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
    if (
      !inConsole ||
      !onAnswer ||
      !run.workspace_id ||
      !run.requested_by_user_id
    )
      return null
    return (
      <IntegrationQuestion
        key={JSON.stringify([
          run.workspace_id,
          run.requested_by_user_id,
          run.id,
          pending.id,
          pending.integration,
        ])}
        workspaceId={run.workspace_id}
        ownerId={run.requested_by_user_id}
        provider={pending.integration}
        onSubmit={(answer) => onAnswer(run.id, pending.id, answer)}
        t={t}
      />
    )
  }
  return (
    <div
      className="mb-3 text-sm leading-6 [overflow-wrap:anywhere]"
      aria-live="polite"
    >
      {pending.options.length > 0 && onAnswer ? (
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
