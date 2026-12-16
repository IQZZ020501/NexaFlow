import * as React from "react"

import { useLanguage } from "@/contexts/language-provider"
import { useSession } from "@/contexts/session-context"
import { getErrorMessage } from "@/lib/errors"
import type { SystemGovernanceSection, SystemTab } from "./system-navigation"

export type SystemPanelProps<T> = {
  snapshot?: T
  onSnapshot?: (value: T | undefined) => void
}

/** Keep only confirmed data in the shell. Leaving unmounts forms, dialogs and effects. */
export function SystemPanel<T>({
  activeTab,
  id,
  component: Panel,
}: {
  activeTab: SystemTab
  id: SystemGovernanceSection
  component: React.ComponentType<SystemPanelProps<T>>
}) {
  const [snapshot, setSnapshot] = React.useState<T>()
  if (activeTab !== id) return null
  return (
    <div
      id={`system-panel-${id}`}
      aria-labelledby={`system-tab-${id}`}
      role="region"
      className="min-w-0 lg:h-full lg:min-h-0 lg:[scrollbar-gutter:stable] lg:overflow-y-auto lg:overscroll-contain lg:pr-1"
    >
      <Panel snapshot={snapshot} onSnapshot={setSnapshot} />
    </div>
  )
}

/** Invalidate outstanding responses when the panel leaves the screen. */
export function usePanelRequest() {
  const request = React.useRef(0)
  React.useLayoutEffect(() => {
    return () => {
      request.current += 1
    }
  }, [])
  return request
}

/**
 * Provides workspace governance state and localized error reporting for the current session.
 *
 * @returns The session, manageable workspaces, selected workspace, and error reporter
 */
export function useGovernanceContext() {
  const { t } = useLanguage()
  const session = useSession()
  const token = session.isAuthenticated ? session.getToken : null
  const manageableWorkspaces = session.workspaces.filter(
    (workspace) =>
      workspace.status === "active" &&
      (session.me?.user.is_global_admin ||
        session.me?.memberships.some(
          (membership) =>
            membership.workspace_id === workspace.id &&
            membership.role === "admin"
        ))
  )
  const selectedWorkspaceId =
    (session.selectedWorkspaceId &&
    manageableWorkspaces.some((item) => item.id === session.selectedWorkspaceId)
      ? session.selectedWorkspaceId
      : manageableWorkspaces[0]?.id) ?? ""
  const selectedWorkspace =
    manageableWorkspaces.find((item) => item.id === selectedWorkspaceId) ?? null
  const notify = session.notify
  const reportError = React.useCallback(
    (error: unknown) => {
      notify("error", getErrorMessage(error, t))
    },
    [notify, t]
  )
  return {
    session,
    token,
    manageableWorkspaces,
    selectedWorkspaceId,
    selectedWorkspace,
    reportError,
  }
}
