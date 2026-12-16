"use client"

import { LoaderCircleIcon } from "lucide-react"

import { useLanguage } from "@/contexts/language-provider"

export function DetailLoading() {
  const { t } = useLanguage()

  return (
    <div
      role="status"
      className="flex h-full min-h-[60vh] items-center justify-center gap-2 text-sm text-muted-foreground"
    >
      <LoaderCircleIcon className="size-4 animate-spin motion-reduce:animate-none" />
      {t("正在加载")}
    </div>
  )
}
