import { redirect } from "next/navigation"

import { SystemShell, type SystemTab } from "@/components/system/system-shell"

const SYSTEM_TABS: readonly string[] = [
  "workspaces",
  "teams",
  "team-members",
  "memories",
  "users",
  "audit",
  "permissions",
]

/**
 * Renders the system page for the requested tab.
 *
 * Invalid tab values redirect to the workspaces tab.
 */
export default async function SystemTabPage({
  params,
}: {
  params: Promise<{ tab: string }>
}) {
  const { tab } = await params

  if (!SYSTEM_TABS.includes(tab)) {
    redirect("/system/workspaces")
  }

  return <SystemShell activeTab={tab as SystemTab} />
}
