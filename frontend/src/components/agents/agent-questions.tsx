"use client"

import * as React from "react"
import {
  CircleCheckIcon,
  LoaderCircleIcon,
  MessageCircleIcon,
} from "lucide-react"
import { AgentToolCallRow } from "./agent-tool-call-row"
import { Button } from "@/components/ui/button"
import type { TFunction } from "@/i18n"
import {
  mergeAgentQuestion,
  pendingQuestion,
  type QuestionRun,
} from "@/lib/agent-questions"
import type { AgentQuestion } from "@/lib/api/agents"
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
      if (
        !run ||
        pendingQuestion(run)?.id !== questionId ||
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
  const answer = question.answer
  if (!answer) return null
  return (
    <AgentToolCallRow
      title={t("已回答 · {answer}", { answer: answer.replace(/\s+/g, " ") })}
      icon={<MessageCircleIcon className="size-3.5" />}
      statusIcon={<CircleCheckIcon className="size-3.5" aria-hidden="true" />}
    >
      {() => (
        <div className="space-y-1 [overflow-wrap:anywhere] whitespace-pre-wrap">
          <p>{question.question}</p>
          <p className="font-medium text-foreground">{answer}</p>
        </div>
      )}
    </AgentToolCallRow>
  )
}

export function AgentQuestions({
  run,
  onAnswer,
  t,
}: {
  run: QuestionRun
  onAnswer?: AnswerQuestion
  t: TFunction
}) {
  const pending = pendingQuestion(run)
  if (!pending) return null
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
