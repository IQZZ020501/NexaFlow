import { notFound } from "next/navigation"

import { EmbedChat } from "@/components/apps/embed-chat"

type Props = {
  params: Promise<{ id: string }>
  searchParams: Promise<{
    theme?: string | string[]
    color?: string | string[]
  }>
}

export default async function EmbedPage({ params, searchParams }: Props) {
  const [{ id }, { theme, color }] = await Promise.all([params, searchParams])
  if (!/^[a-z0-9_-]{1,128}$/i.test(id)) notFound()
  return (
    <EmbedChat
      applicationId={id}
      theme={theme === "light" || theme === "dark" ? theme : "auto"}
      color={
        typeof color === "string" && /^#[a-f0-9]{6}$/i.test(color)
          ? color
          : "#2563eb"
      }
    />
  )
}
