"use client"

import * as React from "react"
import { UploadIcon } from "lucide-react"

import { FilterDropdown } from "@/components/app/filter-dropdown"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Field, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { useLanguage } from "@/contexts/language-provider"
import { useSession } from "@/contexts/session-context"
import {
  importApplication,
  previewApplication,
  type Agent,
  type ApplicationPreview,
} from "@/lib/api/agents"
import type { RegisteredModel } from "@/lib/api/llm"
import { getErrorMessage } from "@/lib/errors"
import {
  ApplicationResourceFields,
  loadResourceChoices,
  modelOptions,
  resourceMappings,
  type ResourceChoice,
} from "./application-resource-fields"

export function downloadApplication(name: string, file: Blob) {
  const filename = name
    .replace(/[\\/:*?"<>|\p{Cc}\p{Cf}]+/gu, "-")
    .replace(/^[.\s]+|[.\s]+$/g, "")
  const anchor = document.createElement("a")
  const url = URL.createObjectURL(file)
  try {
    anchor.href = url
    anchor.download = `${filename || "NexaFlow"}.nf`
    anchor.click()
  } finally {
    URL.revokeObjectURL(url)
  }
}

export function ApplicationImport({
  workspaceId,
  models,
  onCreated,
}: {
  workspaceId: string
  models: RegisteredModel[]
  onCreated: (agent: Agent) => void
}) {
  const { getToken, notify } = useSession()
  const { t } = useLanguage()
  const input = React.useRef<HTMLInputElement>(null)
  const [draft, setDraft] = React.useState<{
    file: File
    preview: ApplicationPreview
    choices: ResourceChoice[]
  } | null>(null)
  const [name, setName] = React.useState("")
  const [modelId, setModelId] = React.useState("")
  const [imageId, setImageId] = React.useState("")
  const [busy, setBusy] = React.useState(false)
  const ready =
    !busy &&
    name.trim() &&
    modelId &&
    draft?.choices.every((item) => item.selected)
  const workspaceModels = models.filter(
    (item) => item.workspace_id === workspaceId
  )
  const llms = modelOptions(workspaceModels, "LLM", t)
  const images = modelOptions(workspaceModels, "IMAGE", t)

  async function selectFile(file: File) {
    if (!file.name.toLowerCase().endsWith(".nf")) {
      notify("error", t("请选择 .nf 格式的应用文件。"))
      return
    }
    if (file.size > 8 * 1024 * 1024) {
      notify("error", t("应用文件不能超过 8 MiB。"))
      return
    }
    setBusy(true)
    try {
      const app = await previewApplication(getToken, workspaceId, file)
      const choices = await loadResourceChoices(
        app.resources ?? [],
        getToken,
        workspaceId,
        workspaceModels,
        t
      )
      setName(app.name)
      setModelId(llms.find((item) => item.value === app.model_id)?.value ?? "")
      setImageId(
        images.find((item) => item.value === app.image_model_id)?.value ?? ""
      )
      setDraft({ file, preview: app, choices })
    } catch (error) {
      notify("error", getErrorMessage(error, t))
    } finally {
      setBusy(false)
    }
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    if (!draft || !ready) return
    setBusy(true)
    try {
      const created = await importApplication(
        getToken,
        workspaceId,
        draft.file,
        {
          name: name.trim(),
          model_id: modelId,
          image_model_id: imageId,
          resource_mappings: resourceMappings(draft.choices),
        }
      )
      setDraft(null)
      onCreated(created)
    } catch (error) {
      notify("error", getErrorMessage(error, t))
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <input
        ref={input}
        type="file"
        hidden
        accept=".nf"
        aria-label={t("选择导入文件")}
        onChange={(event) => {
          const file = event.target.files?.[0]
          event.target.value = ""
          if (file) void selectFile(file)
        }}
      />
      <Button
        type="button"
        variant="outline"
        disabled={busy || !llms.length}
        onClick={() => input.current?.click()}
      >
        <UploadIcon data-icon="inline-start" />
        {t("导入应用")}
      </Button>
      {draft && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open && !busy) setDraft(null)
          }}
        >
          <DialogContent>
            <form className="flex min-w-0 flex-col gap-5" onSubmit={submit}>
              <DialogHeader>
                <DialogTitle>{t("导入应用")}</DialogTitle>
                <DialogDescription>
                  {t(
                    "系统将校验文件完整性和目标工作空间的资源权限，并创建未发布的草稿。运行前请检查草稿内容。"
                  )}
                </DialogDescription>
              </DialogHeader>
              <Field>
                <FieldLabel htmlFor="import-app-name">
                  {t(
                    draft.preview.app_type === "workflow"
                      ? "工作流名称"
                      : "Agent 名称"
                  )}
                </FieldLabel>
                <Input
                  id="import-app-name"
                  maxLength={120}
                  required
                  disabled={busy}
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="import-model">{t("选择模型")}</FieldLabel>
                <FilterDropdown
                  id="import-model"
                  ariaLabel={t("选择模型")}
                  value={modelId}
                  options={
                    modelId
                      ? llms
                      : [{ label: t("选择模型"), value: "" }, ...llms]
                  }
                  onChange={setModelId}
                  disabled={busy}
                />
              </Field>
              {draft.preview.image_model_id && (
                <Field>
                  <FieldLabel htmlFor="import-image">
                    {t("选择生图模型")}
                  </FieldLabel>
                  <FilterDropdown
                    id="import-image"
                    ariaLabel={t("选择生图模型")}
                    value={imageId}
                    options={[
                      {
                        label: t("未指定（仅有一个可用模型时自动选择）"),
                        value: "",
                      },
                      ...images,
                    ]}
                    onChange={setImageId}
                    disabled={busy}
                  />
                </Field>
              )}
              <ApplicationResourceFields
                choices={draft.choices}
                onChange={(choices) => setDraft({ ...draft, choices })}
                busy={busy}
                t={t}
              />
              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  disabled={busy}
                  onClick={() => setDraft(null)}
                >
                  {t("取消")}
                </Button>
                <Button type="submit" disabled={!ready}>
                  {t(busy ? "导入中" : "开始导入")}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      )}
    </>
  )
}
