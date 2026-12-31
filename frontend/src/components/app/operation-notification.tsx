"use client"

import { useEffect, useEffectEvent } from "react"
import { CircleCheckIcon, CircleOffIcon, InfoIcon, XIcon } from "lucide-react"
import { useLanguage } from "@/contexts/language-provider"
import { useNotification } from "@/contexts/notification-context"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import type { AppNotification } from "@/lib/notifications"

const NOTIFICATION_STYLES: Record<
  AppNotification["kind"],
  {
    icon: typeof CircleCheckIcon
    surface: string
    iconClass: string
    dismissClass: string
  }
> = {
  success: {
    icon: CircleCheckIcon,
    surface:
      "border-emerald-200/90 bg-emerald-50/95 text-emerald-700 dark:border-emerald-800/70 dark:bg-emerald-950/90 dark:text-emerald-200",
    iconClass: "text-emerald-700 dark:text-emerald-300",
    dismissClass:
      "text-emerald-700/75 hover:bg-emerald-600/10 hover:text-emerald-800 dark:text-emerald-300/80 dark:hover:bg-emerald-400/15 dark:hover:text-emerald-100",
  },
  error: {
    icon: CircleOffIcon,
    surface:
      "border-rose-200/90 bg-rose-50/95 text-rose-700 dark:border-rose-800/70 dark:bg-rose-950/90 dark:text-rose-200",
    iconClass: "text-rose-700 dark:text-rose-300",
    dismissClass:
      "text-rose-700/75 hover:bg-rose-600/10 hover:text-rose-800 dark:text-rose-300/80 dark:hover:bg-rose-400/15 dark:hover:text-rose-100",
  },
  info: {
    icon: InfoIcon,
    surface:
      "border-sky-200/90 bg-sky-50/95 text-sky-700 dark:border-sky-800/70 dark:bg-sky-950/90 dark:text-sky-200",
    iconClass: "text-sky-700 dark:text-sky-300",
    dismissClass:
      "text-sky-700/75 hover:bg-sky-600/10 hover:text-sky-800 dark:text-sky-300/80 dark:hover:bg-sky-400/15 dark:hover:text-sky-100",
  },
}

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

  const style = NOTIFICATION_STYLES[notification.kind]
  const Icon = style.icon
  const isError = notification.kind === "error"

  return (
    <div
      className={cn(
        "fixed top-16 left-1/2 z-[60] w-fit max-w-[min(calc(100vw-2rem),26rem)] -translate-x-1/2 animate-in fade-in-0 slide-in-from-top-2 duration-200 motion-reduce:animate-none",
        !belowHeader && "sm:top-4"
      )}
      role={isError ? "alert" : "status"}
      aria-live={isError ? "assertive" : "polite"}
    >
      <div
        className={cn(
          "flex gap-2.5 rounded-2xl border pl-4 pr-2 text-sm shadow-[0_4px_16px_-2px_rgba(15,23,42,0.08)] backdrop-blur-md dark:shadow-[0_8px_24px_-4px_rgba(0,0,0,0.45)]",
          isError ? "items-start py-2.5" : "items-center py-2",
          style.surface
        )}
      >
        <Icon
          className={cn(
            "size-[18px] shrink-0 stroke-[1.75]",
            isError && "mt-0.5",
            style.iconClass
          )}
        />
        <div className="min-w-0 flex-1">
          {isError ? (
            <p className="font-medium leading-5">{t("操作失败")}</p>
          ) : null}
          <p
            className={cn(
              "max-h-[40dvh] overflow-y-auto leading-5 [overflow-wrap:anywhere] break-words whitespace-pre-wrap",
              isError ? "mt-0.5 font-normal" : "font-medium"
            )}
          >
            {notification.message}
          </p>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className={cn(
            "size-7 rounded-full",
            isError && "-mt-0.5",
            style.dismissClass
          )}
          onClick={onDismiss}
          aria-label={t("关闭提示")}
          title={t("关闭提示")}
        >
          <XIcon className="size-4 stroke-[1.75]" />
        </Button>
      </div>
    </div>
  )
}
