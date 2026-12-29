import {
  ArrowUpIcon,
  HistoryIcon,
  MessageCircleIcon,
  PaperclipIcon,
  SquarePenIcon,
  XIcon,
} from "lucide-react"
import { useLanguage } from "@/contexts/language-provider"
import type { Agent } from "@/lib/api/agents"
import type { EmbedSettings } from "@/lib/api/embed-settings"
import { embedForeground } from "@/lib/embed-color"
import { useMediaQuery } from "@/lib/use-media-query"
import { cn } from "@/lib/utils"
import type { EmbedAppearance } from "./embed-snippet"
import { AgentAvatarImage } from "./agent-chat-icon"

/** A local illustration. Changing settings never starts a visitor session. */
export function EmbedPreview({
  agent,
  avatar,
  settings,
  appearance,
}: {
  agent: Pick<Agent, "name" | "app_type" | "interaction_config" | "description">
  avatar?: string
  settings: EmbedSettings
  appearance: EmbedAppearance
}) {
  const { t } = useLanguage()
  const systemDark = useMediaQuery("(prefers-color-scheme: dark)")
  const { theme, mode, width, height, position } = appearance
  const dark = theme === "dark" || (theme === "auto" && systemDark)
  const widget = mode === "widget"
  const interaction = agent.interaction_config
  const style = agent.app_type === "agent" ? interaction.appearance : undefined
  const color = style?.primary_color ?? appearance.color
  const accent = { backgroundColor: color, color: embedForeground(color) }

  return (
    <div
      aria-hidden="true"
      className={cn(
        "absolute inset-0 grid grid-cols-1 gap-2.5 overflow-hidden p-1",
        widget
          ? "grid-rows-[minmax(0,1fr)_auto] items-end"
          : "grid-rows-1 items-center",
        position === "bottom-left" ? "justify-items-start" : "justify-items-end"
      )}
    >
      <div
        className={cn(
          "flex min-h-0 flex-col overflow-hidden rounded-xl border text-[0.8125rem] shadow-sm",
          dark
            ? "border-neutral-700 bg-neutral-950 text-neutral-50"
            : "border-neutral-200 bg-white text-neutral-950"
        )}
        style={{
          width: widget ? `${65 + ((width - 300) / 420) * 35}%` : "100%",
          height: `${70 + ((height - 360) / 600) * 30}%`,
        }}
      >
        <div className="flex shrink-0 items-center gap-2.5 border-b border-current/10 px-3 py-2.5">
          {avatar ? (
            <span className="size-7 shrink-0 rounded-lg">
              <AgentAvatarImage src={avatar} />
            </span>
          ) : (
            <span className="shrink-0 rounded-lg p-1.5" style={accent}>
              <MessageCircleIcon className="size-4" />
            </span>
          )}
          <span className="min-w-0 flex-1 truncate font-semibold">
            {agent.name}
          </span>
          {settings.show_history && (
            <HistoryIcon className="size-3.5 shrink-0" />
          )}
          <SquarePenIcon className="size-3.5 shrink-0" />
        </div>
        <div className="min-h-0 flex-1 overflow-hidden p-3">
          <p className="line-clamp-3 w-fit max-w-[90%] rounded-2xl rounded-tl-md bg-current/5 px-3 py-2 text-xs leading-5 [overflow-wrap:anywhere]">
            {style?.welcome_message ||
              (agent.app_type === "workflow" && interaction.prologue) ||
              agent.description ||
              t("你好！有什么可以帮你？")}
          </p>
        </div>
        <div className="m-3 mt-0 flex shrink-0 items-center gap-2 rounded-xl border border-current/15 py-2 pr-2 pl-3 text-xs shadow-xs">
          {settings.allow_uploads &&
            (agent.app_type === "agent" || interaction.file_upload) && (
              <PaperclipIcon className="size-3.5 shrink-0" />
            )}
          <span className="flex-1 truncate opacity-70">
            {interaction.user_input_title || t("请输入问题")}
          </span>
          <span className="shrink-0 rounded-full p-1.5" style={accent}>
            <ArrowUpIcon className="size-3" />
          </span>
        </div>
      </div>
      {widget && (
        <span className="rounded-full p-2.5 shadow-sm" style={accent}>
          <XIcon className="size-4" />
        </span>
      )}
    </div>
  )
}
