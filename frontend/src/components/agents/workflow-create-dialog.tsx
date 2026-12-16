"use client"

import * as React from "react"
import {
  ArrowRightIcon,
  CheckIcon,
  ChevronRightIcon,
  FileTextIcon,
  LoaderCircleIcon,
  MessageCircleIcon,
  RouteIcon,
  SquareDashedIcon,
} from "lucide-react"

import { FilterDropdown } from "@/components/app/filter-dropdown"
import { KnowledgeIcon } from "@/components/knowledge/knowledge-icon"
import { Button } from "@/components/ui/button"
import {
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Field, FieldLabel } from "@/components/ui/field"
import type { KnowledgeBase } from "@/lib/api/knowledge"
import {
  WORKFLOW_TEMPLATES,
  type WorkflowTemplate,
} from "@/lib/workflows/templates"
import {
  AgentBasicFields,
  AgentOptionalFields,
  type AgentBasicFieldsProps,
} from "./agent-basic-fields"

const templateDetails = {
  blank: { icon: SquareDashedIcon, hint: "在画布上自由添加和连接节点。" },
  qa: { icon: MessageCircleIcon, hint: "由 AI 直接回答用户的问题。" },
  knowledge: {
    icon: KnowledgeIcon,
    hint: "先检索知识库，再由 AI 根据检索结果回答。",
  },
  document: { icon: FileTextIcon, hint: "上传文档后，由 AI 提炼要点。" },
  classify: { icon: RouteIcon, hint: "识别问题类型，发送对应的预设回复。" },
} as const

type WorkflowCreateDialogProps = AgentBasicFieldsProps & {
  template: WorkflowTemplate
  onTemplateChange: (id: WorkflowTemplate) => void
  bases: KnowledgeBase[]
  base?: KnowledgeBase
  saveDisabled: boolean
  onSubmit: React.FormEventHandler<HTMLFormElement>
  onCancel: () => void
  onCloseAutoFocus?: (event: Event) => void
}

export function WorkflowCreateDialog({
  template,
  onTemplateChange,
  bases,
  base,
  saveDisabled,
  onSubmit,
  onCancel,
  onCloseAutoFocus,
  ...fields
}: WorkflowCreateDialogProps) {
  const { t, setForm, readOnly: isSaving } = fields
  const [expanded, setExpanded] = React.useState(false)

  return (
    <DialogContent
      className="block max-w-[44rem] rounded-xl p-0"
      onCloseAutoFocus={onCloseAutoFocus}
    >
      <form
        onSubmit={onSubmit}
        className="grid grid-cols-1 sm:grid-cols-[15rem_minmax(0,1fr)] sm:grid-rows-[auto_1fr_auto]"
      >
        <DialogHeader className="gap-2 px-5 pt-5 sm:col-start-2 sm:px-7 sm:pt-7">
          <DialogTitle>{t("新建工作流")}</DialogTitle>
          <DialogDescription aria-live="polite">
            {t(templateDetails[template].hint)}
          </DialogDescription>
        </DialogHeader>

        <div className="mt-4 px-5 sm:col-start-1 sm:row-span-3 sm:row-start-1 sm:mt-0 sm:border-r sm:bg-muted/35 sm:px-3 sm:py-7">
          <fieldset className="min-w-0" disabled={isSaving}>
            <legend className="mb-2 text-xs font-medium text-muted-foreground sm:mb-4 sm:px-3 sm:text-sm">
              {t("工作流模板")}
            </legend>
            <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-1">
              {WORKFLOW_TEMPLATES.map(({ id, label }) => {
                const Icon = templateDetails[id].icon
                return (
                  <label
                    key={id}
                    className="relative min-w-0 cursor-pointer first:col-span-full"
                  >
                    <input
                      type="radio"
                      name="workflow-template"
                      value={id}
                      className="peer sr-only"
                      checked={template === id}
                      onChange={() => onTemplateChange(id)}
                    />
                    <span className="flex h-full min-h-10 items-center gap-2 rounded-lg border border-transparent bg-muted/40 px-2 py-2 text-xs text-muted-foreground transition-colors peer-checked:border-border peer-checked:bg-card peer-checked:font-medium peer-checked:text-foreground peer-checked:shadow-xs peer-focus-visible:ring-2 peer-focus-visible:ring-ring/60 peer-disabled:opacity-60 hover:bg-muted hover:text-foreground sm:min-h-11 sm:bg-transparent sm:px-2.5 sm:text-sm">
                      <Icon
                        aria-hidden="true"
                        className={
                          template === id
                            ? "hidden size-4 shrink-0 sm:block"
                            : "size-4 shrink-0"
                        }
                      />
                      <span className="min-w-0 [overflow-wrap:anywhere]">
                        {t(label)}
                      </span>
                      {template === id ? (
                        <CheckIcon
                          aria-hidden="true"
                          className="order-first size-4 shrink-0 text-primary sm:order-last sm:ml-auto"
                        />
                      ) : null}
                    </span>
                  </label>
                )
              })}
            </div>
          </fieldset>
        </div>

        <div className="flex min-w-0 flex-col gap-4 px-5 pt-5 sm:col-start-2 sm:px-7 sm:pt-6">
          <AgentBasicFields {...fields} />
          {template === "knowledge" ? (
            <Field>
              <FieldLabel htmlFor="workflow-knowledge-base">
                {t("知识库")}
              </FieldLabel>
              <FilterDropdown
                id="workflow-knowledge-base"
                ariaLabel={t("选择知识库")}
                value={
                  base?.id ?? t(bases.length ? "选择知识库" : "暂无可用知识库")
                }
                options={bases.map(({ name, id }) => ({
                  label: name,
                  value: id,
                }))}
                modal={false}
                disabled={isSaving || !bases.length}
                className="h-9 min-w-0 px-3 dark:border-input dark:bg-input/30"
                onChange={(id) =>
                  setForm((current) => ({ ...current, knowledgeBaseIds: [id] }))
                }
              />
            </Field>
          ) : null}
          <button
            type="button"
            aria-expanded={expanded}
            disabled={isSaving}
            className="group flex min-h-8 cursor-pointer items-center gap-1.5 rounded-md text-left text-sm text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60"
            onClick={() => setExpanded(!expanded)}
          >
            <ChevronRightIcon
              aria-hidden="true"
              className="size-4 shrink-0 transition-transform group-aria-expanded:rotate-90"
            />
            <span className="shrink-0 font-medium">{t("更多设置")}</span>
            {!expanded ? (
              <span aria-hidden="true" className="ml-1 text-xs">
                {t("描述、生图模型")}
              </span>
            ) : null}
          </button>
          {expanded ? <AgentOptionalFields {...fields} /> : null}
        </div>

        <DialogFooter className="sticky bottom-0 flex-row flex-wrap justify-end bg-background p-5 sm:col-start-2 sm:px-7 sm:py-6">
          <Button
            type="button"
            variant="ghost"
            disabled={isSaving}
            onClick={onCancel}
          >
            {t("取消")}
          </Button>
          <Button type="submit" disabled={saveDisabled}>
            {t("创建并进入画布")}
            {isSaving ? (
              <LoaderCircleIcon className="animate-spin" />
            ) : (
              <ArrowRightIcon data-icon="inline-end" />
            )}
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  )
}
