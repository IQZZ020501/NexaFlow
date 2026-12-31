"use client"

import * as React from "react"
import { LoaderCircleIcon, UploadIcon, XIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field"
import { IconButton } from "@/components/ui/icon-button"
import { Input } from "@/components/ui/input"
import { useLanguage } from "@/contexts/language-provider"
import {
  createAgentSkill,
  inspectSkillImport,
  publishAgentSkill,
  updateAgentSkill,
  type AgentSkill,
  type ConversationSkillDraft,
  type SkillDraft,
} from "@/lib/api/agent-skills"
import type { AccessToken } from "@/lib/api-client"
import { getErrorMessage } from "@/lib/errors"
import { SkillTextPreview } from "./skill-file-preview"
import { MAX_SKILL_BYTES, prepareSkillUpload } from "./skill-files"
import { SkillImport } from "./skill-import"
import { SkillPackageEditor } from "./skill-package-editor"

function SkillFields({
  draft,
  onChange,
  disabled,
  readOnly,
  length,
}: {
  draft: SkillDraft
  onChange: (draft: SkillDraft) => void
  disabled: boolean
  readOnly: boolean
  length: number
}) {
  const { t } = useLanguage()
  const [preview, setPreview] = React.useState(false)
  const { name, description, definition } = draft
  const { instructions } = definition
  return (
    <FieldGroup className="flex-1">
      <Field>
        <FieldLabel htmlFor="skill-name">{t("显示名称")}</FieldLabel>
        <Input
          id="skill-name"
          value={name}
          maxLength={120}
          disabled={disabled}
          onChange={(event) => onChange({ ...draft, name: event.target.value })}
        />
      </Field>
      <Field>
        <FieldLabel htmlFor="skill-description">{t("描述")}</FieldLabel>
        <Input
          id="skill-description"
          value={description}
          maxLength={500}
          disabled={disabled}
          onChange={(event) =>
            onChange({ ...draft, description: event.target.value })
          }
        />
      </Field>
      <Field className="flex-1">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <FieldLabel htmlFor="skill-instructions">{t("技能指令")}</FieldLabel>
          <div className="flex gap-0.5 rounded-lg bg-muted p-0.5">
            <Button
              size="sm"
              variant={preview ? "ghost" : "outline"}
              aria-pressed={!preview}
              onClick={() => setPreview(false)}
            >
              {t(readOnly ? "源码" : "编辑")}
            </Button>
            <Button
              size="sm"
              variant={preview ? "outline" : "ghost"}
              aria-pressed={preview}
              onClick={() => setPreview(true)}
            >
              {t("预览")}
            </Button>
          </div>
        </div>
        <textarea
          id="skill-instructions"
          value={instructions}
          disabled={disabled}
          hidden={preview}
          aria-invalid={length > 12000}
          aria-describedby="skill-instructions-count"
          className="min-h-56 flex-1 resize-none rounded-lg border border-input bg-transparent p-3 font-mono text-sm leading-6 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
          onChange={(event) =>
            onChange({
              ...draft,
              definition: { ...definition, instructions: event.target.value },
            })
          }
        />
        {preview && (
          <div className="flex min-h-56 flex-1 flex-col overflow-hidden rounded-lg border">
            <SkillTextPreview
              format="md"
              source={instructions}
              title={t("技能指令预览")}
            />
          </div>
        )}
        <span
          id="skill-instructions-count"
          className="text-right text-xs text-muted-foreground tabular-nums"
        >
          {length > 12000 ? (
            <span className="text-destructive">
              {t("最多输入 {value} 个字符", { value: 12000 })} ·{" "}
            </span>
          ) : null}
          {length} / 12000
        </span>
      </Field>
    </FieldGroup>
  )
}

export function SkillDialog({
  open,
  onOpenChange,
  token,
  workspaceId,
  skill,
  startImport = false,
  conversationDraft,
  onSaved,
  onMessage,
  returnFocusRef,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  token: AccessToken
  workspaceId: string
  skill?: AgentSkill
  startImport?: boolean
  conversationDraft?:
    | Pick<ConversationSkillDraft, "name" | "description" | "instructions">
    | SkillDraft
  onSaved: () => void
  onMessage: (kind: "success" | "error", message: string) => void
  returnFocusRef?: React.RefObject<HTMLElement | null>
}) {
  const { t } = useLanguage()
  const fileRef = React.useRef<HTMLInputElement>(null)
  const [draft, setDraft] = React.useState<SkillDraft>(() => ({
    name: skill?.name ?? conversationDraft?.name ?? "",
    description: skill?.description ?? conversationDraft?.description ?? "",
    definition:
      skill?.definition ??
      (conversationDraft && "definition" in conversationDraft
        ? conversationDraft.definition
        : {
            instructions: conversationDraft?.instructions ?? "",
            intents: [],
            input_schema: { type: "object", additionalProperties: false },
            output_schema: { type: "object", additionalProperties: false },
            knowledge_base_ids: [],
            tools: [],
            files: {},
            execution_timeout_seconds: 30,
            guardrails: {
              allow_external_reads: false,
              allow_external_writes: false,
              require_approval_for_external_writes: true,
            },
          }),
  }))
  const [picker, setPicker] = React.useState<"initial" | "replace" | null>(
    startImport ? "initial" : null
  )
  const [savedId, setSavedId] = React.useState(skill?.id)
  const [busyAction, setBusyAction] = React.useState<
    "import" | "save" | "publish" | null
  >(null)
  const [error, setError] = React.useState<string | null>(null)
  const busy = busyAction !== null
  const readOnly = Boolean(skill && !skill.can_manage)
  const canImport = !readOnly && !conversationDraft
  const { instructions } = draft.definition
  const instructionLength = Array.from(instructions).length
  const cannotSave =
    busy ||
    !draft.name.trim() ||
    !draft.description.trim() ||
    !instructions.trim() ||
    instructionLength > 12000
  function cancel() {
    if (busy) return
    if (picker === "replace") {
      setError(null)
      setPicker(null)
    } else onOpenChange(false)
  }

  async function importFiles(source: File | File[] | DataTransfer) {
    if (busy || !canImport) return
    setBusyAction("import")
    setError(null)
    try {
      const file =
        source instanceof File ? source : await prepareSkillUpload(source)
      if (typeof file === "string") {
        setError(t(file))
        return
      }
      if (!/\.(md|zip)$/i.test(file.name)) {
        setError(t("请上传 SKILL.md 或 zip。"))
        return
      }
      if (file.size > MAX_SKILL_BYTES) {
        setError(t("技能包不能超过 2 MiB"))
        return
      }
      const imported = await inspectSkillImport(token, workspaceId, file)
      setDraft(imported)
      setPicker(null)
    } catch (cause) {
      setError(getErrorMessage(cause, t))
    } finally {
      setBusyAction(null)
    }
  }

  async function save(publish: boolean) {
    if (readOnly || cannotSave || (publish && conversationDraft)) return
    setBusyAction(publish ? "publish" : "save")
    setError(null)
    try {
      // The backend regenerates SKILL.md, preserving imported metadata and files.
      const payload = {
        ...draft,
        name: draft.name.trim(),
        description: draft.description.trim(),
      }
      const saved = savedId
        ? await updateAgentSkill(token, workspaceId, savedId, payload)
        : await createAgentSkill(token, workspaceId, payload)
      setSavedId(saved.id)
      onSaved() // A failed publication still leaves a visible, editable draft.
      if (publish) {
        await publishAgentSkill(token, workspaceId, saved.id)
        onSaved()
      }
      onMessage("success", t(publish ? "技能已发布" : "技能草稿已保存"))
      onOpenChange(false)
    } catch (cause) {
      const message = getErrorMessage(cause, t)
      setError(message)
      onMessage("error", message)
    } finally {
      setBusyAction(null)
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(value) => {
        if (!value) cancel()
      }}
    >
      <DialogContent
        side={picker ? "center" : "right"}
        className={
          picker
            ? "sm:max-w-lg"
            : "flex max-w-full flex-col gap-0 overflow-hidden p-0 sm:max-w-4xl lg:max-w-5xl"
        }
        onCloseAutoFocus={(event) => {
          if (returnFocusRef?.current) {
            event.preventDefault()
            returnFocusRef.current.focus()
          }
        }}
      >
        {canImport && (
          <input
            ref={fileRef}
            type="file"
            accept=".md,.zip"
            hidden
            aria-label={t("选择技能文件")}
            disabled={busy}
            onChange={(event) => {
              const file = event.target.files?.[0]
              event.target.value = ""
              if (file) void importFiles(file)
            }}
          />
        )}
        {picker ? (
          <SkillImport
            busy={busy}
            error={error}
            replacing={picker === "replace"}
            onCancel={cancel}
            onChoose={() => fileRef.current?.click()}
            onFiles={(source) => void importFiles(source)}
          />
        ) : (
          <>
            <DialogHeader className="shrink-0 gap-1 border-b px-4 pt-[max(0.75rem,env(safe-area-inset-top))] pb-3 sm:px-6">
              <div className="flex items-center gap-2">
                <DialogTitle>
                  {conversationDraft
                    ? t("保存为技能")
                    : skill
                      ? t("编辑技能")
                      : t("创建技能")}
                </DialogTitle>
                {skill?.current_version_number ? (
                  <span className="text-xs text-muted-foreground">
                    {t("已发布版本：{version}", {
                      version: skill.current_version_number,
                    })}
                  </span>
                ) : null}
                <IconButton
                  className="ml-auto"
                  label={t("关闭")}
                  disabled={busy}
                  onClick={cancel}
                >
                  <XIcon />
                </IconButton>
              </div>
              <DialogDescription>
                {conversationDraft
                  ? t(
                      "请检查并移除隐私信息和不适用的指令。草稿仅本人可见，可在工具页继续编辑和发布。"
                    )
                  : t(
                      "技能是按需加载的指令与文件包，不会自动生成或授权外部工具。"
                    )}
              </DialogDescription>
            </DialogHeader>
            <SkillPackageEditor
              files={draft.definition.files}
              busy={busy}
              readOnly={readOnly}
              onChange={(files) => {
                setError(null)
                setDraft({
                  ...draft,
                  definition: { ...draft.definition, files },
                })
              }}
              actions={
                canImport && (
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={busy}
                    aria-busy={busyAction === "import"}
                    onClick={() => {
                      setError(null)
                      setPicker("replace")
                    }}
                  >
                    {busyAction === "import" ? (
                      <LoaderCircleIcon className="animate-spin motion-reduce:animate-none" />
                    ) : (
                      <UploadIcon />
                    )}
                    {t(busyAction === "import" ? "导入中" : "导入技能")}
                  </Button>
                )
              }
            >
              <SkillFields
                draft={draft}
                length={instructionLength}
                onChange={setDraft}
                disabled={busy || readOnly}
                readOnly={readOnly}
              />
            </SkillPackageEditor>
            {error && (
              <p
                role="alert"
                className="max-h-24 overflow-auto px-4 pb-3 text-sm break-words text-destructive sm:px-6"
              >
                {error}
              </p>
            )}
            <DialogFooter className="shrink-0 flex-row flex-wrap justify-end border-t px-4 py-3 sm:px-6">
              <Button variant="outline" disabled={busy} onClick={cancel}>
                {t("取消")}
              </Button>
              {!readOnly && (
                <>
                  <Button
                    variant={conversationDraft ? "default" : "outline"}
                    aria-busy={busyAction === "save"}
                    disabled={cannotSave}
                    onClick={() => void save(false)}
                  >
                    {busyAction === "save" && (
                      <LoaderCircleIcon className="animate-spin motion-reduce:animate-none" />
                    )}
                    {t(busyAction === "save" ? "保存中" : "保存草稿")}
                  </Button>
                  {!conversationDraft && (
                    <Button
                      aria-busy={busyAction === "publish"}
                      disabled={cannotSave}
                      onClick={() => void save(true)}
                    >
                      {busyAction === "publish" && (
                        <LoaderCircleIcon className="animate-spin motion-reduce:animate-none" />
                      )}
                      {t(busyAction === "publish" ? "发布中" : "保存并发布")}
                    </Button>
                  )}
                </>
              )}
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}
