import { headers } from "next/headers"
import type { ReactNode } from "react"

/** Resolve the share image against the installation serving this public link. */
export default async function PublicLayout({
  children,
}: {
  children: ReactNode
}) {
  const request = await headers()
  const host = request.get("host")
  const protocol =
    request.get("x-forwarded-proto") === "http" ? "http" : "https"
  const image = "/NexaFlow-logo.png"

  return (
    <>
      <meta
        property="og:image"
        content={host ? `${protocol}://${host}${image}` : image}
      />
      {children}
    </>
  )
}
