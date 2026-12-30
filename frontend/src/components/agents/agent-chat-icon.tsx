"use client"

import { createContext, useContext, type ComponentPropsWithoutRef } from "react"
import Image from "next/image"
import { MessageCircleIcon } from "lucide-react"

import type { AgentAppearance } from "@/lib/api/agents"
import { NexaFlowBotAvatar, type NexaFlowBotState } from "./nexaflow-bot-avatar"

// Trim the outer animation margins so the Bot fills the existing chat avatar slots.
export const CHAT_BOT_VIEW_BOX = "30 30 180 180"

export const AgentAppearanceContext = createContext<{
  appearance?: AgentAppearance
  avatar?: string
}>({})

export function AgentAvatarImage({
  src,
  hideBranding,
  botState,
}: {
  src?: string
  hideBranding?: boolean
  botState?: NexaFlowBotState
}) {
  const { avatar, appearance } = useContext(AgentAppearanceContext)
  const image = src ?? avatar
  if (image) {
    return (
      <Image
        src={image}
        alt=""
        width={160}
        height={160}
        className="size-full rounded-[inherit] object-cover"
      />
    )
  }
  if (hideBranding ?? appearance?.hide_branding) {
    return <MessageCircleIcon className="size-4" />
  }
  if (!botState) return <AgentChatIcon className="size-4" />
  return (
    <NexaFlowBotAvatar
      size={32}
      viewBox={CHAT_BOT_VIEW_BOX}
      className="size-full"
      state={botState}
    />
  )
}

export function AgentChatIcon(props: ComponentPropsWithoutRef<"svg">) {
  return (
    <svg
      viewBox="0 0 24 24"
      width="1em"
      height="1em"
      fill="currentColor"
      aria-hidden="true"
      focusable="false"
      {...props}
    >
      <path
        fillRule="evenodd"
        d="M2 10.9C2 5.5 6.2 2 12 2s10 3.5 10 8.9-4.2 9-10 9a14 14 0 0 1-2.3-.2l-4.9 2.2a.8.8 0 0 1-1.1-.9l.9-4.2A8.3 8.3 0 0 1 2 10.9Z M11.43 5.55Q12 4.08 12.57 5.55C13.5 8.72 14.38 9.53 17.52 10.43Q18.96 11 17.52 11.57C14.38 12.47 13.5 13.28 12.57 16.45Q12 17.92 11.43 16.45C10.5 13.28 9.62 12.47 6.48 11.57Q5.04 11 6.48 10.43C9.62 9.53 10.5 8.72 11.43 5.55Z"
      />
    </svg>
  )
}
