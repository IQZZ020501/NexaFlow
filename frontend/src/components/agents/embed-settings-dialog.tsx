"use client"

import * as React from "react"
import { CheckIcon, CodeXmlIcon, CopyIcon, EyeIcon, XIcon } from "lucide-react"
import { Tabs } from "radix-ui"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { useLanguage } from "@/contexts/language-provider"
import type { AccessToken } from "@/lib/api-client"
import type { Agent } from "@/lib/api/agents"
import {
  getPublicAgentProfile,
  type PublicAgentProfile,
} from "@/lib/api/public-agents"
import {
  getEmbedSettings,
  saveEmbedSettings,
  type EmbedSettings,
} from "@/lib/api/embed-settings"
import { getErrorMessage } from "@/lib/errors"
import { EmbedAppearanceFields, EmbedOptions } from "./embed-appearance-fields"
import { EmbedPreview } from "./embed-preview"
import { defaultEmbedAppearance, embedSnippet } from "./embed-snippet"

type Props = {
  agent: Pick<
    Agent,
    | "id"
    | "name"
    | "app_type"
    | "description"
    | "published"
    | "interaction_config"
    | "has_unpublished_changes"
  >
  token: AccessToken
  workspaceId: string
  notify: (kind: "success" | "error", message: string) => void
  onCopy: (value: string) => void
  onClose: () => void
}

function validOrigin(value: string) {
  const match = /^https?:\/\/([a-z0-9.-]+)(:\d{1,5})?\/?$/i.exec(value)
  if (!match || value.length > 260) return false
  const host = match[1].toLowerCase()
  const label = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/
  if (host.length > 253 || !host.split(".").every((part) => label.test(part))) {
    return false
  }
  try {
    const url = new URL(value)
    if (url.hostname !== host || url.port === "0") return false
    return (
      url.protocol === "https:" ||
      ["localhost", "127.0.0.1"].includes(url.hostname)
    )
  } catch {
    return false
  }
}

export function EmbedSettingsDialog({
  agent,
  token,
  workspaceId,
  notify,
  onClose,
  onCopy,
}: Props) {
  const { t } = useLanguage()
  const [attempt, setAttempt] = React.useState(0)
  const [loadError, setLoadError] = React.useState<unknown>(null)
  const [saving, setSaving] = React.useState(false)
  const [saved, setSaved] = React.useState<EmbedSettings | null>(null)
  const [draft, setDraft] = React.useState<EmbedSettings | null>(null)
  const [origins, setOrigins] = React.useState("")
  const [appearance, setAppearance] = React.useState(defaultEmbedAppearance)
  const useAgentAppearance = agent.app_type === "agent"
  const [profile, setProfile] = React.useState<PublicAgentProfile | null>()
  // Never preview an unpublished draft as the live site's branding.
  const needsProfile =
    useAgentAppearance &&
    agent.published &&
    (agent.has_unpublished_changes ||
      !!agent.interaction_config.appearance?.avatar_key)
  React.useEffect(() => {
    if (!needsProfile) return
    let active = true
    void getPublicAgentProfile(agent.id, token).then(
      (result) => {
        if (active) setProfile(result)
      },
      () => {
        if (active) setProfile(null)
      }
    )
    return () => {
      active = false
    }
  }, [agent.id, needsProfile, token])
  const published =
    needsProfile && profile?.id === agent.id ? profile : undefined
  const preview = published ? { ...published, app_type: agent.app_type } : agent
  const loadingProfile = needsProfile && profile === undefined

  function applySettings(settings: EmbedSettings) {
    setSaved(settings)
    setDraft(settings)
    setOrigins(settings.allowed_origins.join("\n"))
  }

  React.useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    void getEmbedSettings(token, workspaceId, agent.id, signal).then(
      (settings) => {
        if (!signal.aborted) applySettings(settings)
      },
      (error) => {
        if (!signal.aborted) setLoadError(error)
      }
    )
    return () => controller.abort()
  }, [agent.id, workspaceId, token, attempt])

  const allowedOrigins = origins
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
  const originsError =
    draft?.enabled && !allowedOrigins.length
      ? t("启用嵌入前请添加网站。")
      : allowedOrigins.length > 20 || !allowedOrigins.every(validOrigin)
        ? t("请检查网站地址，仅填写协议、域名和可选端口。")
        : null
  const changed =
    draft?.enabled !== saved?.enabled ||
    draft?.access_mode !== saved?.access_mode ||
    draft?.show_history !== saved?.show_history ||
    draft?.allow_uploads !== saved?.allow_uploads ||
    origins !== saved?.allowed_origins.join("\n")
  const copyHint = !agent.published
    ? t("发布后可复制嵌入代码。")
    : !saved?.enabled || changed
      ? t("启用嵌入并保存设置后即可复制代码。")
      : null

  async function save() {
    if (!draft || saving || originsError || !changed) return
    setSaving(true)
    try {
      const result = await saveEmbedSettings(token, workspaceId, agent.id, {
        ...draft,
        allowed_origins: allowedOrigins,
      })
      applySettings(result)
      notify("success", t("嵌入设置已保存"))
    } catch (error) {
      notify("error", getErrorMessage(error, t))
    } finally {
      setSaving(false)
    }
  }

  const code =
    draft &&
    embedSnippet(
      window.location.origin,
      agent.id,
      needsProfile && !published ? t("智能体") : preview.name,
      appearance,
      useAgentAppearance
    )

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) onClose()
      }}
    >
      <DialogContent className="max-w-4xl grid-cols-1 grid-rows-[auto_minmax(0,1fr)_auto] gap-0 overflow-hidden rounded-xl p-0">
        <DialogHeader className="flex-row items-center justify-between gap-3 border-b px-4 py-4 sm:px-6">
          <div className="min-w-0 space-y-1.5">
            <DialogTitle>{t("嵌入网站")}</DialogTitle>
            <DialogDescription className="text-xs leading-5 max-sm:sr-only">
              {t(
                useAgentAppearance
                  ? "头像、主题色和欢迎语跟随已发布的 Agent。"
                  : "访问设置对所有嵌入生效。外观随代码复制。"
              )}
            </DialogDescription>
          </div>
          <div className="flex shrink-0 items-center gap-3 sm:gap-5">
            {draft && (
              <label className="flex cursor-pointer items-center gap-2 text-[0.8125rem] font-medium">
                {t("启用嵌入")}
                <input
                  type="checkbox"
                  role="switch"
                  checked={draft.enabled}
                  disabled={saving}
                  className="relative h-5 w-9 cursor-pointer appearance-none rounded-full bg-muted-foreground/35 transition-colors outline-none after:absolute after:top-0.5 after:left-0.5 after:size-4 after:rounded-full after:bg-background after:shadow-sm after:transition-transform checked:bg-primary checked:after:translate-x-4 focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 motion-reduce:after:transition-none"
                  onChange={(event) =>
                    setDraft({ ...draft, enabled: event.target.checked })
                  }
                />
              </label>
            )}
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="-mr-1.5 text-muted-foreground"
              disabled={saving}
              aria-label={t("关闭")}
              title={t("关闭")}
              onClick={onClose}
            >
              <XIcon />
            </Button>
          </div>
        </DialogHeader>
        {loadError ? (
          <div
            role="alert"
            className="flex items-center justify-between gap-3 p-6 text-sm"
          >
            {getErrorMessage(loadError, t)}
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setLoadError(null)
                setAttempt((n) => n + 1)
              }}
            >
              {t("重试")}
            </Button>
          </div>
        ) : draft ? (
          <>
            <div className="grid min-h-0 grid-cols-1 overflow-y-auto overscroll-contain max-md:auto-rows-max md:grid-cols-[minmax(0,0.96fr)_minmax(0,1.04fr)] md:overflow-hidden">
              <div className="@container min-w-0 space-y-5 p-4 text-[0.8125rem] md:min-h-0 md:overflow-y-auto md:px-6 md:py-5">
                <fieldset className="grid min-w-0 gap-3.5" disabled={saving}>
                  <EmbedOptions
                    label={t("访问方式")}
                    value={draft.access_mode}
                    choices={[
                      ["login", t("登录访问")],
                      ["anonymous", t("匿名访问")],
                    ]}
                    onChange={(access_mode) =>
                      setDraft({ ...draft, access_mode })
                    }
                  />
                  {draft.access_mode === "anonymous" && (
                    <p className="rounded-md border border-amber-500/40 bg-amber-500/10 p-2 text-xs leading-5">
                      {t(
                        "任何人都可以匿名使用此应用，消耗发布者的资源。网站白名单只限制网页嵌入，无法阻止直接调用。"
                      )}
                    </p>
                  )}
                  <label className="grid min-w-0 gap-2 font-medium">
                    {t("允许嵌入的网站")}
                    <textarea
                      rows={2}
                      className="max-h-36 min-h-16 w-full resize-y rounded-lg border border-input bg-background px-3 py-2 font-mono text-xs leading-5 font-normal outline-none placeholder:text-muted-foreground/70 focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/20 aria-invalid:border-destructive/50"
                      placeholder={t("https://example.com")}
                      value={origins}
                      aria-invalid={Boolean(originsError)}
                      aria-describedby="embed-origins-help"
                      onChange={(event) => setOrigins(event.target.value)}
                    />
                  </label>
                  <div
                    id="embed-origins-help"
                    className="-mt-2 space-y-1 text-xs leading-5 text-muted-foreground"
                  >
                    <p>
                      {t(
                        "每行填写一个 HTTPS 来源，最多 20 个。本机测试可用 HTTP。"
                      )}
                    </p>
                    {originsError && (
                      <p className="text-destructive" role="alert">
                        {originsError}
                      </p>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-x-6 gap-y-2">
                    {(["show_history", "allow_uploads"] as const).map(
                      (field) => (
                        <label
                          key={field}
                          className="flex cursor-pointer items-center gap-2"
                        >
                          <span className="relative flex shrink-0">
                            <input
                              type="checkbox"
                              className="peer size-4 cursor-pointer appearance-none rounded-[5px] border border-input bg-background shadow-xs outline-none checked:border-primary checked:bg-primary focus-visible:ring-2 focus-visible:ring-ring"
                              checked={draft[field]}
                              onChange={(event) =>
                                setDraft({
                                  ...draft,
                                  [field]: event.target.checked,
                                })
                              }
                            />
                            <CheckIcon
                              aria-hidden="true"
                              strokeWidth={3}
                              className="pointer-events-none absolute inset-0 m-auto hidden size-3 text-primary-foreground peer-checked:block"
                            />
                          </span>
                          {t(
                            field === "show_history"
                              ? "显示历史对话"
                              : "允许文件上传"
                          )}
                        </label>
                      )
                    )}
                  </div>
                  {draft.allow_uploads &&
                    agent.app_type === "workflow" &&
                    !agent.interaction_config.file_upload && (
                      <p className="text-xs text-muted-foreground">
                        {t("文件上传还需在应用中开启并发布。")}
                      </p>
                    )}
                </fieldset>
                <EmbedAppearanceFields
                  appearance={appearance}
                  setAppearance={setAppearance}
                  useAgentAppearance={useAgentAppearance}
                />
              </div>
              <Tabs.Root
                defaultValue="preview"
                className="flex min-h-0 min-w-0 flex-col gap-3 border-t bg-muted/35 p-4 md:border-t-0 md:border-l md:px-6 md:py-5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Tabs.List aria-label={t("嵌入网站")} className="flex gap-4">
                    {(["preview", "code"] as const).map((tab) => (
                      <Tabs.Trigger
                        key={tab}
                        value={tab}
                        className="inline-flex h-9 cursor-pointer items-center gap-1.5 border-b-2 border-transparent text-[0.8125rem] font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring data-[state=active]:border-foreground data-[state=active]:text-foreground"
                      >
                        {tab === "preview" ? (
                          <EyeIcon className="hidden size-4 sm:block" />
                        ) : (
                          <CodeXmlIcon className="hidden size-4 sm:block" />
                        )}
                        {t(tab === "preview" ? "实时预览" : "嵌入代码")}
                      </Tabs.Trigger>
                    ))}
                  </Tabs.List>
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    disabled={Boolean(copyHint) || loadingProfile}
                    onClick={() => {
                      if (code) onCopy(code)
                    }}
                  >
                    <CopyIcon data-icon="inline-start" />
                    {t("复制代码")}
                  </Button>
                </div>
                <Tabs.Content
                  value="preview"
                  className="relative h-72 min-h-0 rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring md:h-auto md:flex-1"
                >
                  {needsProfile && !published ? (
                    <p
                      role="status"
                      className="p-4 text-xs text-muted-foreground"
                    >
                      {loadingProfile
                        ? t("加载中")
                        : t("暂时无法预览已发布的外观。")}
                    </p>
                  ) : (
                    <EmbedPreview
                      agent={preview}
                      avatar={published?.avatar_data}
                      settings={draft}
                      appearance={appearance}
                    />
                  )}
                </Tabs.Content>
                <Tabs.Content
                  value="code"
                  className="relative h-72 min-h-0 overflow-y-auto overscroll-contain rounded-lg border bg-background outline-none focus-visible:ring-2 focus-visible:ring-ring md:h-auto md:flex-1"
                >
                  <pre className="absolute inset-x-0 top-0 p-4 text-xs leading-5 [overflow-wrap:anywhere] whitespace-pre-wrap">
                    <code>{code}</code>
                  </pre>
                </Tabs.Content>
              </Tabs.Root>
            </div>
            <DialogFooter className="flex-row flex-wrap items-center justify-end gap-x-2 gap-y-3 border-t px-4 py-3.5 sm:px-6">
              {copyHint && (
                <p className="mr-auto basis-full text-xs leading-5 text-muted-foreground sm:min-w-0 sm:flex-1">
                  {copyHint}
                </p>
              )}
              <Button
                type="button"
                variant="outline"
                disabled={saving}
                onClick={onClose}
              >
                {t("关闭")}
              </Button>
              <Button
                type="button"
                disabled={saving || !changed || Boolean(originsError)}
                onClick={save}
              >
                {t(saving ? "保存中" : "保存配置")}
              </Button>
            </DialogFooter>
          </>
        ) : (
          <p role="status" className="p-6 text-sm text-muted-foreground">
            {t("正在加载")}
          </p>
        )}
      </DialogContent>
    </Dialog>
  )
}
