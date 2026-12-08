import { ToolsPage as UnifiedToolsPage } from "@/components/tools/tools-page"

/**
 * Renders the tools page.
 */
export default async function ToolsPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string | string[] }>
}) {
  const { tab } = await searchParams
  const firstTab = Array.isArray(tab) ? tab[0] : tab
  const kind = firstTab === "mcp" ? "mcp" : "builtin"
  return <UnifiedToolsPage key={kind} initialKind={kind} />
}
