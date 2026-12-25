"use client"

import * as React from "react"
import Image from "next/image"
import { ArrowUpRightIcon } from "lucide-react"

import { Button } from "@/components/ui/button"
import { useLanguage } from "@/contexts/language-provider"
import type { AgentInteractionConfig } from "@/lib/api/agents"
import { cn } from "@/lib/utils"

const greetings = [
  "今天想做点什么？",
  "我们从哪里开始？",
  "有什么新想法？",
  "今天想聊点什么？",
  "需要我搭把手吗？",
  "想一起解决什么问题？",
] as const

export function AgentConversationWelcome({
  compact = false,
}: {
  compact?: boolean
}) {
  const { t } = useLanguage()
  const [index, setIndex] = React.useState(0)

  React.useLayoutEffect(() => {
    let timer: number
    function show(current: number) {
      setIndex(current)
      const delay = 20_000 + Math.floor(Math.random() * 20_001)
      timer = window.setTimeout(() => {
        // Choose from the other greetings, even if the random value repeats.
        const offset = 1 + Math.floor(Math.random() * (greetings.length - 1))
        show((current + offset) % greetings.length)
      }, delay)
    }
    show(Math.floor(Math.random() * greetings.length))
    return () => window.clearTimeout(timer)
  }, [])

  return (
    <div
      className={cn(
        "@container mx-auto flex w-full max-w-2xl flex-col items-center text-center",
        compact ? "mb-5 gap-2" : "mb-8 gap-4"
      )}
    >
      <Image
        src="/NexaFlow-welcome.svg"
        alt=""
        width={compact ? 48 : 80}
        height={compact ? 48 : 80}
        className={cn(
          "shrink-0 dark:invert",
          compact ? "size-12" : "size-16 @lg:size-20"
        )}
      />
      <h2
        className={cn(
          compact ? "text-[1.375rem]" : "text-2xl @lg:text-[2rem]",
          "leading-tight font-semibold tracking-tight text-balance"
        )}
      >
        {t(greetings[index])}
      </h2>
    </div>
  )
}

export function AgentConversationStarters({
  value,
  disabled,
  onSelect,
}: {
  value: AgentInteractionConfig
  disabled: boolean
  onSelect: (prompt: string) => void
}) {
  const { t } = useLanguage()
  const tasks = value.quick_tasks?.filter(
    (task) => task.title.trim() && task.prompt.trim()
  )
  if (!tasks?.length) return null
  return (
    <div
      role="group"
      aria-label={t("对话引导")}
      className="@container mx-auto mt-5 flex w-full max-w-3xl [scrollbar-width:none] flex-nowrap items-center justify-center-safe gap-2 overflow-x-auto p-1 [&::-webkit-scrollbar]:hidden"
    >
      {tasks.map((task, index) => (
        <Button
          key={index}
          type="button"
          variant="outline"
          disabled={disabled}
          title={task.title}
          className="h-auto min-h-[38px] w-fit max-w-full gap-1.5 rounded-full bg-background px-3 py-2 text-[0.8125rem] leading-5 font-normal shadow-xs transition-colors hover:bg-muted/70 motion-reduce:transition-none @2xl:min-w-24 @2xl:shrink dark:bg-transparent dark:hover:bg-muted/70"
          onClick={() => onSelect(task.prompt)}
        >
          <span className="truncate">{task.title}</span>
          <ArrowUpRightIcon
            aria-hidden="true"
            className="size-3.5"
            strokeWidth={1.75}
          />
        </Button>
      ))}
    </div>
  )
}
