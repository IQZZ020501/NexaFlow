"use client"

import { useLanguage } from "@/contexts/language-provider"

export function NoWorkspace() {
  const { t } = useLanguage()
  return (
    <div role="status" className="mx-auto max-w-md px-4 py-12 text-center">
      <h1 className="text-lg font-semibold">{t("当前没有可用工作空间")}</h1>
      <p className="mt-2 text-sm text-muted-foreground">
        {t("请切换到可用的工作空间，或联系管理员加入工作空间。")}
      </p>
    </div>
  )
}
