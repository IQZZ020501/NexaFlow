import type { AgentQuestion } from "@/lib/api/agents"

export type QuestionRun = {
  id: string
  status: string
  questions?: AgentQuestion[]
}

export function pendingQuestion(run: QuestionRun) {
  const question = run.questions?.at(-1)
  if (run.status === "awaiting_input" && question && !question.answer)
    return question
}

type QuestionEvent = {
  type: string
  turn: number
  tool_name?: string
  status: string
  input?: Record<string, unknown>
}

// A reply can arrive before the worker emits its tool result. Keep one row
// at the original step, including when a follow-up split the Run into segments.
export function questionSteps<T extends QuestionEvent>(
  visible: T[],
  events: T[],
  questions: AgentQuestion[] | undefined,
  completedSegment = false
): (T | AgentQuestion)[] {
  if (!questions?.some((question) => question.answer)) return visible
  const steps: (T | AgentQuestion)[] = [...visible]
  const calls = events.filter(
    (event) =>
      event.type === "tool" &&
      (event.tool_name === "ask_user" ||
        event.tool_name === "connect_integration") &&
      event.status !== "failed"
  )
  for (const question of questions) {
    if (!question.answer) continue
    const turn = question.turn
    // Older questions lack a turn. Prefer the prompt when available.
    const match = calls.findIndex((event) => {
      if (question.integration)
        return event.tool_name === "connect_integration" && event.turn === turn
      if (event.tool_name !== "ask_user") return false
      return turn != null
        ? event.turn === turn
        : typeof event.input?.question !== "string" ||
            event.input.question.trim() === question.question
    })
    if (match !== -1) {
      const [call] = calls.splice(match, 1)
      const index = steps.indexOf(call)
      if (index !== -1) steps[index] = question
      continue
    }

    const next = turn != null && events.find((event) => event.turn > turn)
    if (next) {
      const index = steps.indexOf(next)
      if (index !== -1) steps.splice(index, 0, question)
    } else if (!completedSegment) {
      steps.push(question)
    }
  }
  return steps
}

// A stream replay or a delayed POST receipt must never reopen a completed question.
export function mergeAgentQuestion<T extends QuestionRun>(
  runs: T[],
  runId: string,
  question: AgentQuestion
): T[] {
  return runs.map((run) => {
    if (
      run.id !== runId ||
      ["succeeded", "failed", "cancelled"].includes(run.status)
    )
      return run
    const questions = run.questions ?? []
    const index = questions.findIndex((item) => item.id === question.id)
    if (
      index !== -1 &&
      (questions[index].answer || index !== questions.length - 1)
    )
      return run
    return {
      ...run,
      waiting: null,
      status: question.answer ? "queued" : "awaiting_input",
      questions: [
        ...(index === -1 ? questions : questions.slice(0, index)),
        question,
      ],
    }
  })
}

export function hasOlderQuestions(current: QuestionRun, incoming: QuestionRun) {
  if (
    current.id !== incoming.id ||
    !current.questions?.length ||
    ["succeeded", "failed", "cancelled"].includes(incoming.status)
  )
    return false
  const size = incoming.questions?.length ?? 0
  return (
    size < current.questions.length ||
    (size === current.questions.length &&
      !!current.questions.at(-1)?.answer &&
      !incoming.questions?.at(-1)?.answer)
  )
}
