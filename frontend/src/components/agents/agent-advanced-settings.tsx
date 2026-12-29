"use client"

import * as React from "react"
import {
  CheckIcon,
  ChevronDownIcon,
  SlidersHorizontalIcon,
  SettingsIcon,
} from "lucide-react"

import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Input } from "@/components/ui/input"
import { IconButton } from "@/components/ui/icon-button"
import type { AgentInteractionConfig } from "@/lib/api/agents"
import type { RegisteredModel } from "@/lib/api/llm"
import type { AgentBasicFieldsProps } from "./agent-basic-fields"
import { AgentSettingsSection } from "./agent-settings-section"

function Choice({
  label,
  value,
  options,
  disabled,
  onChange,
  className = "grid min-w-0 gap-1.5 text-sm",
  describedBy,
}: {
  label: string
  value?: string
  options: [string, string][]
  disabled: boolean
  onChange: (value: string) => void
  className?: string
  describedBy?: string
}) {
  const selected = options.find(([id]) => id === (value ?? ""))?.[1] ?? value
  return (
    <div className={className}>
      <span>{label}</span>
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            aria-label={label}
            aria-describedby={describedBy}
            variant="outline"
            disabled={disabled}
            className="w-full min-w-0 justify-between font-normal"
          >
            <span className="truncate" title={selected}>
              {selected}
            </span>
            <ChevronDownIcon className="text-muted-foreground" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="start"
          className="max-h-60 w-(--radix-dropdown-menu-trigger-width) min-w-0 overflow-auto"
        >
          {options.map(([id, name]) => (
            <DropdownMenuItem key={id} onSelect={() => onChange(id)}>
              <span className="min-w-0 flex-1 truncate" title={name}>
                {name}
              </span>
              {id === (value ?? "") && <CheckIcon />}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}

function acceptsEffort(model?: RegisteredModel) {
  return ["openai_compatible", "azure_openai"].includes(
    model?.provider_type ?? ""
  )
}

function acceptsTemperature(model?: RegisteredModel) {
  const name = model?.model_name.toLowerCase() ?? ""
  return (
    !acceptsEffort(model) || !name.startsWith("gpt-5") || name.includes("chat")
  )
}

export function optionsForModel(
  config: AgentInteractionConfig,
  model: RegisteredModel
) {
  return {
    ...config,
    ...(!acceptsEffort(model) ? { reasoning_effort: undefined } : {}),
    ...(!acceptsTemperature(model) ? { temperature: undefined } : {}),
  }
}

export function ModelParameters({
  form,
  setForm,
  t,
  readOnly,
  models,
}: AgentBasicFieldsProps) {
  const trigger = React.useRef<HTMLButtonElement>(null)
  const [open, setOpen] = React.useState(false)
  const [effort, setEffort] = React.useState(
    form.interactionConfig.reasoning_effort
  )
  const model = models.find((m) => m.id === form.modelId)
  const config = form.interactionConfig

  function apply(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    event.stopPropagation()
    if (readOnly) return
    const data = new FormData(event.currentTarget)
    const temperature = data.get("temperature")
    const maxTokens = data.get("max_tokens")
    setForm((current) => ({
      ...current,
      interactionConfig: {
        ...current.interactionConfig,
        temperature: temperature ? Number(temperature) : undefined,
        max_tokens: maxTokens ? Number(maxTokens) : undefined,
        reasoning_effort: acceptsEffort(model) ? effort : undefined,
      },
    }))
    setOpen(false)
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <IconButton
        ref={trigger}
        label={t("模型参数")}
        className="size-9 shrink-0 text-muted-foreground hover:text-foreground"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => {
          setEffort(config.reasoning_effort)
          setOpen(true)
        }}
      >
        <SettingsIcon className="size-4" />
      </IconButton>
      <DialogContent
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          trigger.current?.focus()
        }}
      >
        <DialogHeader>
          <DialogTitle>{t("模型参数")}</DialogTitle>
          <DialogDescription>
            {t(
              "留空使用模型默认值。输出上限受模型配置限制，推理强度需要上游模型支持。"
            )}
          </DialogDescription>
        </DialogHeader>
        <form className="grid min-w-0 gap-4" onSubmit={apply}>
          {acceptsTemperature(model) && (
            <label className="grid gap-1.5 text-sm">
              {t("温度 (0–1)")}
              <Input
                name="temperature"
                type="number"
                step="any"
                min="0"
                max="1"
                disabled={readOnly}
                defaultValue={config.temperature}
                placeholder={t("跟随模型")}
              />
            </label>
          )}
          <label className="grid gap-1.5 text-sm">
            {t("最大输出 Token 数")}
            <Input
              name="max_tokens"
              type="number"
              step={1}
              min={1}
              max={131072}
              disabled={readOnly}
              defaultValue={config.max_tokens}
              placeholder={t("跟随模型")}
            />
          </label>
          {acceptsEffort(model) && (
            <Choice
              label={t("推理强度")}
              options={[
                ["", t("跟随模型")],
                ["low", t("低")],
                ["medium", t("中")],
                ["high", t("高")],
              ]}
              disabled={readOnly}
              value={effort}
              onChange={(v) =>
                setEffort(
                  (v || undefined) as AgentInteractionConfig["reasoning_effort"]
                )
              }
            />
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setOpen(false)}
            >
              {t(readOnly ? "关闭" : "取消")}
            </Button>
            {!readOnly && <Button type="submit">{t("应用参数")}</Button>}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export function AgentAdvancedSettings({
  form,
  setForm,
  t,
  readOnly,
  models,
}: AgentBasicFieldsProps) {
  const config = form.interactionConfig
  const modelHintId = React.useId()
  const rulesHintId = React.useId()
  function update(patch: Partial<AgentInteractionConfig>) {
    setForm((current) => ({
      ...current,
      interactionConfig: { ...current.interactionConfig, ...patch },
    }))
  }
  const personal =
    models.find((m) => m.id === config.subagent_model_id)?.visibility ===
    "personal"
  return (
    <AgentSettingsSection
      title={t("高级设置")}
      summary={t("多模型协作与行为限制")}
      icon={
        <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-teal-500/10 text-teal-700 dark:text-teal-400">
          <SlidersHorizontalIcon className="size-4" />
        </span>
      }
    >
      <div className="@container grid min-w-0 gap-5 py-1">
        <div className="grid min-w-0 gap-1.5">
          <Choice
            className="grid min-w-0 items-center gap-x-3 gap-y-2 text-sm font-medium @xs:grid-cols-[1fr_min(58%,12rem)]"
            label={t("子代理模型")}
            describedBy={modelHintId}
            disabled={readOnly}
            value={config.subagent_model_id}
            options={[
              ["", t("跟随主模型")],
              ...models
                .filter((m) => m.status === "active" && m.model_type === "LLM")
                .map((m): [string, string] => [m.id, m.name]),
            ]}
            onChange={(v) => update({ subagent_model_id: v || undefined })}
          />
          <p
            id={modelHintId}
            className={`text-xs leading-5 ${personal ? "text-amber-700 dark:text-amber-400" : "text-muted-foreground"}`}
          >
            {personal
              ? t("个人子代理模型不能发布到工作空间。")
              : t("仅限控制台和工作空间聊天，另选模型时使用其默认参数。")}
          </p>
        </div>
        <div className="grid min-w-0 gap-1.5">
          <label className="grid min-w-0 gap-2 text-sm font-medium">
            {t("行为限制")}
            <textarea
              aria-describedby={rulesHintId}
              className="min-h-24 w-full min-w-0 resize-y rounded-lg border border-input bg-muted/20 px-3 py-2 text-sm leading-6 font-normal shadow-xs transition-[color,box-shadow] outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:bg-background focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-input/20"
              rows={3}
              value={config.behavior_rules ?? ""}
              maxLength={2000}
              disabled={readOnly}
              placeholder={t("例如，缺少数据时先询问，不要自行估算。")}
              onChange={(e) => update({ behavior_rules: e.target.value })}
            />
          </label>
          <p
            id={rulesHintId}
            className="text-xs leading-5 text-muted-foreground"
          >
            {t("规则会加入系统提示词，不能替代权限控制。")}
          </p>
        </div>
      </div>
    </AgentSettingsSection>
  )
}
