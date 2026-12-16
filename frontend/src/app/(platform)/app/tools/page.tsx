"use client"

import { Suspense } from "react"
import { useSearchParams } from "next/navigation"

import { PageLoading } from "@/components/app/page-loading"
import { ToolsPage as UnifiedToolsPage } from "@/components/tools/tools-page"

// Read the tab locally so the main navigation can prefetch a static route.
function ToolsCatalog() {
  const kind = useSearchParams().get("tab") === "mcp" ? "mcp" : "builtin"
  return <UnifiedToolsPage initialKind={kind} />
}

export default function ToolsPage() {
  return (
    <Suspense fallback={<PageLoading />}>
      <ToolsCatalog />
    </Suspense>
  )
}
