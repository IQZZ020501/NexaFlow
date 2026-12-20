"use client"

import type { RunWaiting } from "@/lib/api/agents"
import { useLanguage } from "@/contexts/language-provider"
import { runWaitingLabel } from "@/lib/run-waiting"

export function RunWaitingNotice({ waiting }: { waiting?: RunWaiting | null }) {
  const { t } = useLanguage()
  if (!waiting) return null
  return (
    <p role="status" className="mb-3 text-sm text-muted-foreground last:mb-0">
      {runWaitingLabel(waiting, t)}
    </p>
  )
}
