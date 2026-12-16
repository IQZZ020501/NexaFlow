import type { SystemGovernanceSection } from "./system-navigation"
import { SystemShell } from "./system-shell"

/** Direct links enter the same shell used for in-place tab changes. */
export function SystemGovernancePage({
  section,
}: {
  section: SystemGovernanceSection
}) {
  return <SystemShell activeTab={section} />
}
