"use client"

import * as React from "react"
import { ChevronRightIcon } from "lucide-react"

export function AgentSettingsSection({
  title,
  summary,
  icon,
  children,
}: {
  title: string
  summary: string
  icon: React.ReactNode
  children: React.ReactNode
}) {
  const [open, setOpen] = React.useState(false)
  return (
    <section className="min-w-0 rounded-xl border bg-background shadow-xs">
      <button
        type="button"
        className="flex w-full items-center gap-3 rounded-xl px-4 py-3 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {icon}
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-medium">{title}</span>
          <span className="block truncate text-xs text-muted-foreground">
            {summary}
          </span>
        </span>
        <ChevronRightIcon
          className={`size-4 text-muted-foreground transition-transform ${open ? "rotate-90" : ""}`}
        />
      </button>
      {open && (
        <div className="grid min-w-0 gap-3 border-t px-4 py-3">{children}</div>
      )}
    </section>
  )
}
