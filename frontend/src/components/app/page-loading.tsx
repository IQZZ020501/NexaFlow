"use client"

import { LoaderCircleIcon } from "lucide-react"

import { useLanguage } from "@/contexts/language-provider"
import { cn } from "@/lib/utils"

export function PageLoading({
  className,
  label,
}: {
  className?: string
  label?: string
}) {
  const { t } = useLanguage()

  return (
    <div
      role="status"
      className={cn(
        "flex min-h-72 items-center justify-center gap-2 text-sm text-muted-foreground motion-safe:animate-in motion-safe:delay-100 motion-safe:fade-in-0 motion-safe:fill-mode-backwards",
        className
      )}
    >
      <LoaderCircleIcon
        aria-hidden="true"
        className="size-4 animate-spin motion-reduce:animate-none"
      />
      {label ?? t("正在加载")}
    </div>
  )
}
