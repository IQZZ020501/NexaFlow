"use client"

import * as React from "react"
import { LoaderCircleIcon } from "lucide-react"
import { useRouter } from "next/navigation"

import { useLanguage } from "@/contexts/language-provider"
import { useSession } from "@/contexts/session-context"
import { safeAuthDestination } from "@/lib/auth-path"

export function EnterpriseLoginComplete({ next }: { next?: string }) {
  const { t } = useLanguage()
  const { isAuthenticated, isSessionRestored } = useSession()
  const router = useRouter()

  React.useEffect(() => {
    if (!isSessionRestored) return
    router.replace(isAuthenticated ? safeAuthDestination(next) : "/login")
  }, [isAuthenticated, isSessionRestored, next, router])

  return (
    <main className="flex min-h-dvh items-center justify-center gap-2 bg-muted/30 p-6 text-sm text-muted-foreground">
      <LoaderCircleIcon className="size-4 animate-spin" />
      {t("正在完成企业登录")}
    </main>
  )
}
