"use client"

import * as React from "react"
import type { AppNotification } from "@/lib/notifications"

export const NotificationContext = React.createContext<{
  notification: AppNotification | null
  dismissNotification: () => void
}>({ notification: null, dismissNotification: () => undefined })

export function useNotification() {
  return React.useContext(NotificationContext)
}
