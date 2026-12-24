"use client"

import * as React from "react"

import { Button } from "@/components/ui/button"
import { useLanguage } from "@/contexts/language-provider"
import { useSession } from "@/contexts/session-context"
import type { AccessToken } from "@/lib/api-client"
import {
  getInterestSuggestions,
  updateInterest,
  type InterestDecision,
  type InterestSuggestion,
} from "@/lib/api/memories"
import {
  decidePublicInterest,
  getPublicInterestSuggestions,
} from "@/lib/api/public-agents"
import { getErrorMessage } from "@/lib/errors"

// Recovery runs every 30s and the extraction request can take another 40s.
const POLL_DELAYS_MS = [3000, 5000, 8000, 8000, 8000, 10000, 15000, 15000]

type Props = (
  | { workspaceId: string; publicAgentId?: never }
  | { publicAgentId: string; workspaceId?: never }
) & {
  token: AccessToken
  runId: string
}

export function InterestSuggestionPrompt(props: Props & { runStatus: string }) {
  const { me } = useSession()
  if (props.runStatus !== "succeeded") return null
  const scope = props.workspaceId ?? props.publicAgentId
  return (
    <SuggestionList key={`${me?.user.id}:${scope}:${props.runId}`} {...props} />
  )
}

function SuggestionList({ workspaceId, publicAgentId, token, runId }: Props) {
  const { t } = useLanguage()
  const [items, setItems] = React.useState<InterestSuggestion[]>([])
  const [busyId, setBusyId] = React.useState<string | null>(null)
  const [error, setError] = React.useState<string | null>(null)

  React.useEffect(() => {
    const controller = new AbortController()
    let polls = 0
    let timer: number | null = null

    const load = async () => {
      try {
        const response = await (workspaceId !== undefined
          ? getInterestSuggestions(workspaceId, token, runId, controller.signal)
          : getPublicInterestSuggestions(
              publicAgentId,
              token,
              runId,
              controller.signal
            ))
        if (controller.signal.aborted || !Array.isArray(response?.items)) return
        setItems(response.items)
        if (response.processing && polls < POLL_DELAYS_MS.length) {
          timer = window.setTimeout(() => void load(), POLL_DELAYS_MS[polls++])
        }
      } catch {
        // Optional discovery must not interrupt chat. Pending topics stay in Memory.
      }
    }

    void load()
    return () => {
      controller.abort()
      if (timer !== null) window.clearTimeout(timer)
    }
  }, [publicAgentId, runId, token, workspaceId])

  async function decide(item: InterestSuggestion, status: InterestDecision) {
    if (busyId) return
    setBusyId(item.id)
    setError(null)
    try {
      const decision = { status, expected_updated_at: item.updated_at }
      if (workspaceId !== undefined) {
        await updateInterest(workspaceId, token, item.id, decision)
      } else {
        await decidePublicInterest(
          publicAgentId,
          token,
          runId,
          item.id,
          decision
        )
      }
      setItems((current) => current.filter((entry) => entry.id !== item.id))
    } catch (nextError) {
      setError(getErrorMessage(nextError, t))
    } finally {
      setBusyId(null)
    }
  }

  if (!items.length) return null

  return (
    <section
      className="mx-auto mt-4 w-full max-w-3xl space-y-4 rounded-xl border bg-background px-4 py-3 shadow-sm"
      aria-label={t("兴趣主题")}
      aria-live="polite"
    >
      {items.map((item) => (
        <div key={item.id} className="space-y-2.5 [overflow-wrap:anywhere]">
          <p className="text-sm font-medium">
            {t("将“{topic}”加入兴趣主题吗？", { topic: item.topic })}
          </p>
          <p className="text-xs text-muted-foreground">
            {t("原始依据来自 {count} 次对话", {
              count: item.conversation_count,
            })}
            {" · "}
            {t("仅记录兴趣，不会开启推送。")}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              disabled={busyId !== null}
              onClick={() => void decide(item, "confirmed")}
            >
              {t("关注")}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busyId !== null}
              onClick={() => void decide(item, "dismissed")}
            >
              {t("不感兴趣")}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={busyId !== null}
              onClick={() =>
                setItems((current) =>
                  current.filter((entry) => entry.id !== item.id)
                )
              }
            >
              {t("暂不处理")}
            </Button>
          </div>
        </div>
      ))}
      {error ? (
        <p role="alert" className="mt-2 text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </section>
  )
}
