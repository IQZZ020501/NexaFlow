"use client"

import * as React from "react"
import Image from "next/image"
import { ArrowUpRightIcon } from "lucide-react"

import { Button } from "@/components/ui/button"
import { useLanguage } from "@/contexts/language-provider"
import type { AgentInteractionConfig } from "@/lib/api/agents"
import { cn } from "@/lib/utils"
import { AgentAppearanceContext, CHAT_BOT_VIEW_BOX } from "./agent-chat-icon"
import { NexaFlowBotAvatar } from "./nexaflow-bot-avatar"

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
  const { appearance, avatar } = React.useContext(AgentAppearanceContext)
  const welcome = appearance?.welcome_message?.trim()
  const avatarSize = compact ? 48 : 80
  const avatarClass = compact ? "size-12" : "size-16 @lg:size-20"
  // Both chats mount the welcome after their agent data loads on the client.
  const [index, setIndex] = React.useState(() =>
    Math.floor(Math.random() * greetings.length)
  )

  React.useEffect(() => {
    if (welcome) return
    const delay = 20_000 + Math.floor(Math.random() * 20_001)
    const timer = window.setTimeout(() => {
      // Choose from the other greetings, even if the random value repeats.
      const offset = 1 + Math.floor(Math.random() * (greetings.length - 1))
      setIndex((index + offset) % greetings.length)
    }, delay)
    return () => window.clearTimeout(timer)
  }, [index, welcome])

  return (
    <div
      className={cn(
        "@container mx-auto flex w-full max-w-2xl flex-col items-center text-center",
        compact ? "mb-5 gap-2" : "mb-8 gap-4"
      )}
    >
      {avatar ? (
        <Image
          src={avatar}
          alt=""
          loading="eager"
          width={avatarSize}
          height={avatarSize}
          className={cn("shrink-0 rounded-2xl object-cover", avatarClass)}
        />
      ) : !appearance?.hide_branding ? (
        <NexaFlowBotAvatar
          size={avatarSize}
          viewBox={CHAT_BOT_VIEW_BOX}
          className={avatarClass}
          interactive
        />
      ) : null}
      <h2
        className={cn(
          compact
            ? "text-[1.375rem] font-semibold tracking-tight"
            : "text-2xl font-medium @lg:text-[1.75rem]",
          "max-w-full leading-tight text-balance whitespace-pre-wrap wrap-anywhere"
        )}
      >
        {welcome || t(greetings[index])}
      </h2>
    </div>
  )
}

function updateStarterEdges(row: HTMLDivElement) {
  const overflow = row.scrollWidth - row.clientWidth
  // Allow for fractional scroll positions and elastic overscroll at either end.
  row.toggleAttribute("data-fade-left", overflow > 1 && row.scrollLeft > 1)
  row.toggleAttribute(
    "data-fade-right",
    overflow > 1 && overflow - row.scrollLeft > 1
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
  const rowRef = React.useRef<HTMLDivElement>(null)
  React.useLayoutEffect(() => {
    const row = rowRef.current
    if (!row) return
    updateStarterEdges(row)
    const observer = new ResizeObserver(() => updateStarterEdges(row))
    observer.observe(row)
    // Editing a label or loading a font can change the overflow at the same width.
    for (const button of row.children) observer.observe(button)
    return () => observer.disconnect()
  }, [tasks?.length])

  if (!tasks?.length) return null
  return (
    <div
      ref={rowRef}
      role="group"
      aria-label={t("对话引导")}
      onScroll={(event) => updateStarterEdges(event.currentTarget)}
      className="@container mx-auto mt-5 flex w-full max-w-3xl scroll-px-8 [scrollbar-width:none] flex-nowrap items-center justify-center-safe gap-2 overflow-x-auto p-1 data-fade-left:mask-l-from-[calc(100%-2rem)] data-fade-right:mask-r-from-[calc(100%-2rem)] [&::-webkit-scrollbar]:hidden"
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
