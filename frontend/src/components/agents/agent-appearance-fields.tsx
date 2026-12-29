"use client"

import * as React from "react"
import { CheckIcon, LoaderCircleIcon, PaletteIcon } from "lucide-react"

import { Button } from "@/components/ui/button"
import { Field, FieldLabel } from "@/components/ui/field"
import { useSession } from "@/contexts/session-context"
import { uploadAgentAvatar, type AgentAppearance } from "@/lib/api/agents"
import type { AccessToken } from "@/lib/api-client"
import { embedForeground } from "@/lib/embed-color"
import { getErrorMessage } from "@/lib/errors"
import type { AgentBasicFieldsProps } from "./agent-basic-fields"
import { AgentAvatarImage } from "./agent-chat-icon"
import { AgentSettingsSection } from "./agent-settings-section"

const colors = ["#2563eb", "#7c3aed", "#db2777", "#ea580c", "#059669"]

type Props = Omit<AgentBasicFieldsProps, "models"> & {
  token: AccessToken
  workspaceId: string
}

export function AgentAppearanceFields({
  form,
  setForm,
  readOnly,
  t,
  token,
  workspaceId,
}: Props) {
  const { notify } = useSession()
  const input = React.useRef<HTMLInputElement>(null)
  const messageId = React.useId()
  const appearance = form.interactionConfig.appearance
  const color = appearance?.primary_color
  const avatar =
    appearance?.avatar_key === form.avatarPreview?.avatar_key
      ? form.avatarPreview?.avatar_data
      : undefined
  const uploading = form.avatarUploading

  function change(patch: AgentAppearance | null) {
    setForm((current) => {
      const next = patch && {
        ...current.interactionConfig.appearance,
        ...patch,
      }
      return {
        ...current,
        interactionConfig: {
          ...current.interactionConfig,
          appearance:
            next && Object.values(next).some(Boolean) ? next : undefined,
        },
      }
    })
  }

  async function upload(file: File) {
    const id = form.id
    if (!id || readOnly || uploading) return
    if (file.size > 2 * 1024 * 1024) {
      notify("error", t("头像大小不能超过 2 MiB。"))
      return
    }
    setForm((current) => ({ ...current, avatarUploading: true }))
    try {
      const result = await uploadAgentAvatar(token, workspaceId, id, file)
      setForm((current) =>
        current.id === id && current.avatarUploading
          ? {
              ...current,
              avatarPreview: result,
              avatarUploading: false,
              interactionConfig: {
                ...current.interactionConfig,
                appearance: {
                  ...current.interactionConfig.appearance,
                  avatar_key: result.avatar_key,
                },
              },
            }
          : current
      )
    } catch (error) {
      setForm((current) =>
        current.id === id ? { ...current, avatarUploading: false } : current
      )
      notify("error", getErrorMessage(error, t))
    }
  }

  return (
    <AgentSettingsSection
      title={t("外观设置")}
      summary={t(appearance ? "已自定义" : "默认")}
      icon={
        <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-indigo-500/10 text-indigo-700 dark:text-indigo-400">
          <PaletteIcon className="size-4" aria-hidden="true" />
        </span>
      }
    >
      <fieldset disabled={readOnly} className="grid min-w-0 gap-4 py-1">
        <Field className="gap-2">
          <FieldLabel>{t("应用头像")}</FieldLabel>
          <div className="flex flex-wrap items-center gap-2">
            <span className="grid size-10 shrink-0 place-items-center overflow-hidden rounded-xl bg-muted">
              <AgentAvatarImage
                src={avatar}
                hideBranding={appearance?.hide_branding}
              />
            </span>
            <input
              hidden
              ref={input}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              aria-label={t("应用头像")}
              onChange={(event) => {
                const file = event.target.files?.[0]
                event.target.value = ""
                if (file) void upload(file)
              }}
            />
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={uploading}
              aria-busy={uploading}
              onClick={() => input.current?.click()}
            >
              {uploading && <LoaderCircleIcon className="animate-spin" />}
              {t(appearance?.avatar_key ? "更换头像" : "上传头像")}
            </Button>
            {appearance?.avatar_key && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={uploading}
                onClick={() => change({ avatar_key: undefined })}
              >
                {t("移除")}
              </Button>
            )}
          </div>
          <p className="text-xs text-muted-foreground">
            {t("支持 PNG、JPG 和 WebP，最大 2 MiB，居中裁剪为正方形。")}
          </p>
        </Field>
        <Field className="gap-2">
          <FieldLabel>{t("主题色")}</FieldLabel>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="xs"
              variant={!color ? "secondary" : "outline"}
              aria-pressed={!color}
              onClick={() => change({ primary_color: undefined })}
            >
              {t("跟随主题")}
            </Button>
            {colors.map((hex) => (
              <button
                key={hex}
                type="button"
                aria-label={t("主题色 {color}", { color: hex })}
                aria-pressed={color === hex}
                className="grid size-7 cursor-pointer place-items-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed"
                onClick={() => change({ primary_color: hex })}
              >
                <span
                  className="grid size-6 place-items-center rounded-full"
                  style={{ backgroundColor: hex, color: embedForeground(hex) }}
                >
                  {color === hex && <CheckIcon className="size-4" />}
                </span>
              </button>
            ))}
            <label className="relative flex h-7 cursor-pointer items-center gap-1.5 rounded-md border px-2 text-xs focus-within:ring-2 focus-within:ring-ring">
              <span
                className="size-3 rounded-sm border bg-primary"
                style={{ backgroundColor: color }}
              />
              {color?.toUpperCase() ?? t("自定义")}
              <input
                type="color"
                className="absolute inset-0 size-full cursor-pointer opacity-0"
                aria-label={t("自定义主题色")}
                value={color ?? colors[0]}
                onChange={(event) =>
                  change({ primary_color: event.target.value })
                }
              />
            </label>
          </div>
        </Field>
        <Field className="gap-2">
          <FieldLabel htmlFor={messageId}>{t("欢迎语")}</FieldLabel>
          <textarea
            id={messageId}
            rows={2}
            maxLength={200}
            className="min-h-16 w-full resize-y rounded-lg border border-input bg-transparent px-3 py-2 text-sm outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
            value={appearance?.welcome_message ?? ""}
            placeholder={t("留空使用默认欢迎语")}
            onChange={(event) =>
              change({ welcome_message: event.target.value || undefined })
            }
          />
        </Field>
        <label className="flex cursor-pointer items-center justify-between gap-3 text-sm font-medium">
          {t("隐藏 NexaFlow 标识")}
          <input
            type="checkbox"
            role="switch"
            checked={!!appearance?.hide_branding}
            className="relative h-5 w-9 shrink-0 cursor-pointer appearance-none rounded-full bg-muted-foreground/35 outline-none after:absolute after:top-0.5 after:left-0.5 after:size-4 after:rounded-full after:bg-background after:shadow-sm after:transition-transform checked:bg-primary checked:after:translate-x-4 focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 motion-reduce:after:transition-none"
            onChange={(event) =>
              change({ hide_branding: event.target.checked || undefined })
            }
          />
        </label>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs text-muted-foreground">
            {t("发布后，聊天页和网站嵌入将同步更新。")}
          </p>
          <Button
            type="button"
            size="xs"
            variant="ghost"
            disabled={!appearance || uploading}
            onClick={() => change(null)}
          >
            {t("恢复默认外观")}
          </Button>
        </div>
      </fieldset>
    </AgentSettingsSection>
  )
}
