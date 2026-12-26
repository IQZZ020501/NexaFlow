"use client"

import type * as React from "react"
import { CheckIcon, ChevronDownIcon } from "lucide-react"

import { LazyModelIcon as ModelIcon } from "@/components/llm/lazy-model-icon"
import { ModelScopeLabel } from "@/components/llm/model-scope-label"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Field, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import type { TFunction } from "@/i18n"
import type { RegisteredModel } from "@/lib/api/llm"
import { ModelParameters, optionsForModel } from "./agent-advanced-settings"
import type { AgentFormState } from "./agents-page"

export type AgentBasicFieldsProps = {
  form: AgentFormState
  setForm: React.Dispatch<React.SetStateAction<AgentFormState>>
  models: RegisteredModel[]
  readOnly: boolean
  t: TFunction
}

function AgentModelField(
  props: AgentBasicFieldsProps & { type: "LLM" | "IMAGE" }
) {
  const { form, setForm, models, readOnly, t, type } = props
  const image = type === "IMAGE"
  const id = image ? "agent-image-model" : "agent-model"
  const key = image ? "imageModelId" : "modelId"
  const label = t(image ? "选择生图模型" : "选择模型")
  const options = models.filter(
    (model) =>
      model.model_type === type &&
      (model.status === "active" || model.id === form[key])
  )
  // Saving pins the first active image model when there is no explicit choice.
  const selected =
    options.find((model) => model.id === form[key]) ??
    (image ? options[0] : undefined)

  return (
    <Field className="min-w-0">
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <div className="flex min-w-0 items-center gap-1">
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <Button
              id={id}
              type="button"
              variant="outline"
              className="h-9 min-w-0 flex-1 justify-between px-3 font-normal"
              title={selected?.name}
              disabled={readOnly || (image && !options.length)}
            >
              <span className="flex min-w-0 flex-1 items-center gap-2 truncate text-left">
                {!image && selected ? (
                  <ModelIcon
                    model={selected.model_name}
                    size={16}
                    type="color"
                    className="shrink-0"
                  />
                ) : null}
                <span className="min-w-0 truncate">
                  {selected?.name ?? label}
                </span>
              </span>
              <ChevronDownIcon data-icon="inline-end" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="start"
            className="max-h-72 w-(--radix-dropdown-menu-trigger-width) min-w-0 overflow-y-auto"
          >
            <DropdownMenuGroup>
              {options.map((model) => (
                <DropdownMenuItem
                  key={model.id}
                  title={model.name}
                  className="justify-between"
                  onSelect={() =>
                    setForm((current) => ({
                      ...current,
                      [key]: model.id,
                      interactionConfig:
                        image || current.appType !== "agent"
                          ? current.interactionConfig
                          : optionsForModel(current.interactionConfig, model),
                    }))
                  }
                >
                  <span className="flex min-w-0 items-center gap-2 truncate">
                    <ModelIcon
                      model={model.model_name}
                      size={16}
                      type="color"
                      className="shrink-0"
                    />
                    <span className="min-w-0 truncate">{model.name}</span>
                    <ModelScopeLabel visibility={model.visibility} />
                  </span>
                  {model.id === selected?.id ? (
                    <CheckIcon className="text-primary" />
                  ) : null}
                </DropdownMenuItem>
              ))}
            </DropdownMenuGroup>
          </DropdownMenuContent>
        </DropdownMenu>
        {!image && form.appType === "agent" && form.id ? (
          <ModelParameters key={form.id + ":" + form.modelId} {...props} />
        ) : null}
      </div>
      {image ? (
        <p className="text-xs text-muted-foreground">
          {options.length
            ? t("图片生成工具使用的生图模型。")
            : t("工作空间暂无启用的生图模型，请先在模型页添加。")}
        </p>
      ) : null}
    </Field>
  )
}

export function AgentBasicFields(props: AgentBasicFieldsProps) {
  const { form, setForm, readOnly, t } = props
  return (
    <>
      <Field>
        <FieldLabel htmlFor="agent-name">
          {t(form.appType === "workflow" ? "工作流名称" : "Agent 名称")}
        </FieldLabel>
        <Input
          id="agent-name"
          value={form.name}
          onChange={(event) =>
            setForm((current) => ({
              ...current,
              name: event.target.value,
            }))
          }
          maxLength={120}
          disabled={readOnly}
          required
        />
      </Field>
      <AgentModelField {...props} type="LLM" />
    </>
  )
}

export function AgentOptionalFields(props: AgentBasicFieldsProps) {
  const { form, setForm, readOnly, t } = props
  return (
    <>
      <AgentModelField {...props} type="IMAGE" />
      <Field className="col-span-full">
        <FieldLabel htmlFor="agent-description">{t("描述")}</FieldLabel>
        <textarea
          id="agent-description"
          value={form.description}
          onChange={(event) =>
            setForm((current) => ({
              ...current,
              description: event.target.value,
            }))
          }
          className="min-h-20 w-full resize-y rounded-lg border border-input bg-muted/20 px-3 py-2 text-sm leading-6 shadow-xs transition-[color,box-shadow] outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:bg-background focus-visible:ring-3 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50 dark:bg-input/20"
          placeholder={t(
            form.appType === "workflow"
              ? "说明工作流的用途和适用场景。"
              : "说明 Agent 的用途和适用场景。"
          )}
          maxLength={500}
          rows={3}
          disabled={readOnly}
        />
      </Field>
    </>
  )
}
