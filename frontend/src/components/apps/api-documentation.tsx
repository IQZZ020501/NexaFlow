"use client"

import * as React from "react"
import {
  BookOpenIcon,
  EyeIcon,
  EyeOffIcon,
  KeyRoundIcon,
  LoaderCircleIcon,
  LockKeyholeIcon,
} from "lucide-react"

import { OpenAiApiReference } from "@/components/apps/api-reference"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { useLanguage } from "@/contexts/language-provider"
import { useSession } from "@/contexts/session-context"
import {
  getAuthenticatedAgentApiDocumentation,
  getAgentApiDocumentation,
  type AppType,
} from "@/lib/api/agents"
import {
  getAuthenticatedWorkflowApiDocumentation,
  getWorkflowApiDocumentation,
} from "@/lib/api/public-workflows"

type Props = {
  applicationId: string
  type: AppType
}

/** Try member access first. External readers can unlock with the published key. */
export function ApplicationApiDocumentation({ applicationId, type }: Props) {
  const { t } = useLanguage()
  const { getToken, isAuthenticated, isSessionRestored } = useSession()
  const token = isAuthenticated ? getToken : null
  const agent = type === "agent"
  const [apiKey, setApiKey] = React.useState("")
  const [unlockedName, setUnlockedName] = React.useState<string | null>(null)
  const [session, setSession] = React.useState<{
    token: typeof getToken
    name: string | null
  } | null>(null)
  const [isKeyVisible, setIsKeyVisible] = React.useState(false)
  const [isLoading, setIsLoading] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const isCheckingSession =
    !isSessionRestored ||
    Boolean(token && !unlockedName && session?.token !== token)
  const name = unlockedName ?? (session?.token === token ? session.name : null)

  React.useEffect(() => {
    if (
      !isSessionRestored ||
      !token ||
      unlockedName ||
      session?.token === token
    )
      return
    let current = true
    const lookup = agent
      ? getAuthenticatedAgentApiDocumentation(applicationId, token).then(
          (doc) => doc.agent_name
        )
      : getAuthenticatedWorkflowApiDocumentation(applicationId, token).then(
          (doc) => doc.workflow_name
        )
    lookup
      .catch(() => null)
      .then((name) => {
        if (current) setSession({ token, name })
      })
    return () => {
      current = false
    }
  }, [
    agent,
    applicationId,
    isSessionRestored,
    session?.token,
    token,
    unlockedName,
  ])

  async function handleUnlock(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const key = apiKey.trim()
    if (!key || isLoading) return
    setIsLoading(true)
    setError(null)
    try {
      const appName = agent
        ? (await getAgentApiDocumentation(applicationId, key)).agent_name
        : (await getWorkflowApiDocumentation(applicationId, key)).workflow_name
      setUnlockedName(appName)
      setApiKey("")
      setIsKeyVisible(false)
    } catch {
      setError(
        t(
          agent
            ? "API Key 无效、已撤销或 Agent 未发布。"
            : "API Key 无效、已撤销或工作流未发布。"
        )
      )
    } finally {
      setIsLoading(false)
    }
  }

  return (
    <main className="min-h-dvh bg-muted/20">
      <header className="border-b bg-background">
        <div className="mx-auto flex min-h-16 max-w-5xl items-center gap-3 px-4 pt-[env(safe-area-inset-top)] sm:px-6">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-foreground text-background">
            <BookOpenIcon className="size-4" />
          </span>
          <div className="min-w-0 flex-1">
            <h1 className="truncate text-sm font-semibold">
              {name ?? t(agent ? "Agent API 文档" : "工作流 API 文档")}
            </h1>
            <p className="truncate text-xs text-muted-foreground">
              {t(
                agent
                  ? "此页面只显示当前 Agent 的 API 接口。"
                  : "此页面只显示当前工作流的 API 接口。"
              )}
            </p>
          </div>
          {name ? (
            <Badge variant="outline" className="hidden sm:inline-flex">
              {t("文档已解锁")}
            </Badge>
          ) : null}
          {unlockedName ? (
            <Button
              type="button"
              variant="outline"
              aria-label={t("更换 API Key")}
              onClick={() => setUnlockedName(null)}
            >
              <KeyRoundIcon />
              <span className="hidden sm:inline">{t("更换 API Key")}</span>
            </Button>
          ) : null}
        </div>
      </header>

      <div className="mx-auto w-full max-w-5xl px-4 py-8 pb-[max(2rem,env(safe-area-inset-bottom))] sm:px-6 sm:py-12">
        {isCheckingSession ? (
          <div
            className="flex min-h-48 items-center justify-center"
            role="status"
          >
            <LoaderCircleIcon className="size-5 animate-spin text-muted-foreground" />
            <span className="sr-only">{t("正在加载")}</span>
          </div>
        ) : name ? (
          <OpenAiApiReference applicationId={applicationId} type={type} />
        ) : (
          <section className="mx-auto max-w-md rounded-lg border bg-background p-5 shadow-xs sm:p-6">
            <span className="flex size-10 items-center justify-center rounded-lg bg-primary/10 text-primary">
              <LockKeyholeIcon className="size-5" />
            </span>
            <h2 className="mt-4 text-base font-semibold">
              {t("使用 API Key 查看文档")}
            </h2>
            <p className="mt-1 text-sm leading-6 text-muted-foreground">
              {t(
                agent
                  ? "输入该 Agent 的有效 API Key 后查看专属接口文档。"
                  : "输入该工作流的有效 API Key 后查看专属接口文档。"
              )}
            </p>
            <form className="mt-5 space-y-4" onSubmit={handleUnlock}>
              <label className="block text-sm font-medium">
                {t("API Key")}
                <span className="relative mt-1.5 block">
                  <Input
                    type={isKeyVisible ? "text" : "password"}
                    value={apiKey}
                    onChange={(event) => setApiKey(event.target.value)}
                    className="pr-11 font-mono"
                    placeholder="nxf_..."
                    autoComplete="off"
                    spellCheck={false}
                    maxLength={256}
                    autoFocus
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    className="absolute top-1/2 right-1 -translate-y-1/2"
                    aria-label={t(
                      isKeyVisible ? "隐藏 API Key" : "显示 API Key"
                    )}
                    title={t(isKeyVisible ? "隐藏 API Key" : "显示 API Key")}
                    onClick={() => setIsKeyVisible((visible) => !visible)}
                  >
                    {isKeyVisible ? <EyeOffIcon /> : <EyeIcon />}
                  </Button>
                </span>
              </label>
              {error ? (
                <p role="alert" className="text-sm text-destructive">
                  {error}
                </p>
              ) : null}
              <Button
                type="submit"
                className="w-full"
                disabled={!apiKey.trim() || isLoading}
              >
                {isLoading ? (
                  <LoaderCircleIcon className="animate-spin" />
                ) : (
                  <KeyRoundIcon />
                )}
                {t("验证并查看")}
              </Button>
            </form>
          </section>
        )}
      </div>
    </main>
  )
}
