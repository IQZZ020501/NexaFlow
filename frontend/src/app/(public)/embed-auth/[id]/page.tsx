import { notFound } from "next/navigation"

import { EmbedLogin } from "@/components/apps/embed-login"

type Props = {
  params: Promise<{ id: string }>
  searchParams: Promise<{ origin?: string | string[] }>
}

export default async function EmbedLoginPage({ params, searchParams }: Props) {
  const [{ id }, { origin }] = await Promise.all([params, searchParams])
  if (
    !/^[a-z0-9_-]{1,128}$/i.test(id) ||
    typeof origin !== "string" ||
    origin.length > 260
  ) {
    notFound()
  }
  return <EmbedLogin applicationId={id} origin={origin} />
}
