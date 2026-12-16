"use client"

import { useEffect, useEffectEvent } from "react"
import { CircleCheckIcon, CircleOffIcon, InfoIcon, XIcon } from "lucide-react"
import { useLanguage } from "@/contexts/language-provider"
import { useNotification } from "@/contexts/notification-context"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import type { AppNotification } from "@/lib/notifications"

export function SessionOperationNotification({ belowHeader = false }: { belowHeader?: boolean }) {
  const { notification, dismissNotification } = useNotification()
  return (
    <OperationNotification
      notification={notification}
      onDismiss={dismissNotification}
      belowHeader={belowHeader}
    />
  )
}

/**
 * Displays a success, info, or error notification that closes after 2.5 seconds or manually.
 *
 * @param notification - The notification to display, or `null` when no banner should be rendered.
 * @returns The notification banner, or `null` when no notification is provided.
 */
export function OperationNotification({
  notification,
  onDismiss,
  belowHeader = false,
}: {
  belowHeader?: boolean
  notification: AppNotification | null
  onDismiss: () => void
}) {
  const { t } = useLanguage()
  const dismissExpiredNotification = useEffectEvent(
    (expiredNotification: AppNotification) => {
      if (notification === expiredNotification) {
        onDismiss()
      }
    }
  )

  useEffect(() => {
    if (!notification) return

    const timer = window.setTimeout(() => {
      dismissExpiredNotification(notification)
    }, 2500)

    return () => window.clearTimeout(timer)
  }, [notification])

  if (!notification) {
    return null
  }

  const Icon =
    notification.kind === "success"
      ? CircleCheckIcon
      : notification.kind === "error"
        ? CircleOffIcon
        : InfoIcon

  return (
    <div
      className={cn(
        "fixed top-16 left-1/2 z-[60] w-[calc(100%-2rem)] max-w-xs -translate-x-1/2",
        !belowHeader && "sm:top-4"
      )}
      role={notification.kind === "error" ? "alert" : "status"}
      aria-live={notification.kind === "error" ? "assertive" : "polite"}
    >
      <div
        className={cn(
          "flex items-center gap-3 rounded-lg border bg-background px-3 py-2 text-sm shadow-lg",
          notification.kind === "success"
            ? "border-emerald-300 text-emerald-700 dark:border-emerald-500/50 dark:text-emerald-300"
            : notification.kind === "error"
              ? "border-destructive/50 text-destructive"
              : "border-sky-300 text-sky-700 dark:border-sky-500/50 dark:text-sky-300"
        )}
      >
        <Icon className="size-4 shrink-0" />
        <div className="min-w-0 flex-1">
          {notification.kind === "error" ? (
            <p className="font-medium">{t("操作失败")}</p>
          ) : null}
          <p className="max-h-[40dvh] overflow-y-auto [overflow-wrap:anywhere] break-words whitespace-pre-wrap">
            {notification.message}
          </p>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          onClick={onDismiss}
          aria-label={t("关闭提示")}
          title={t("关闭提示")}
        >
          <XIcon />
        </Button>
      </div>
    </div>
  )
}
