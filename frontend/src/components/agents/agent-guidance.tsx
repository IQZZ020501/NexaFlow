"use client"

import * as React from "react"
import {
  AudioLinesIcon,
  LoaderCircleIcon,
  MessageSquareTextIcon,
  PlusIcon,
  Trash2Icon,
  WandSparklesIcon,
} from "lucide-react"

import { FilterDropdown } from "@/components/app/filter-dropdown"
import type { RegisteredModel } from "@/lib/api/llm"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { useLanguage } from "@/contexts/language-provider"
import type { AgentInteractionConfig } from "@/lib/api/agents"

import { AgentSettingsSection } from "./agent-settings-section"

type QuickTask = NonNullable<AgentInteractionConfig["quick_tasks"]>[number]
const TASK_LIMIT = 4

// Keep the complete prompt even when its button needs a shorter label.
function questionTitle(prompt: string) {
  const text = prompt.trim().replace(/\s+/g, " ")
  const chars = Array.from(text)
  return chars.length > 32 ? chars.slice(0, 31).join("") + "…" : text
}

export function AgentGuidanceFields({
  models = [],
  value,
  onChange,
  disabled,
  onGenerate,
}: {
  models?: Pick<
    RegisteredModel,
    "id" | "model_type" | "status" | "name" | "visibility"
  >[]
  value: AgentInteractionConfig
  onChange: (value: AgentInteractionConfig) => void
  disabled?: boolean
  onGenerate?: () => Promise<QuickTask[]>
}) {
  const { t } = useLanguage()
  const [generating, setGenerating] = React.useState(false)
  const [editing, setEditing] = React.useState<number | null>(null)
  const latest = React.useRef({ value, onChange, disabled })
  React.useLayoutEffect(() => {
    latest.current = { value, onChange, disabled }
    return () => {
      latest.current.disabled = true
    }
  }, [value, onChange, disabled])

  const tasks = value.quick_tasks ?? []
  const active = editing === null ? undefined : tasks[editing]
  const full = tasks.length >= TASK_LIMIT
  const available = models.filter(
    (model) =>
      model.status === "active" &&
      ["STT", "STT_REALTIME"].includes(model.model_type)
  )
  const selected = available.find((model) => model.id === value.stt_model_id)
  const unavailable = Boolean(value.stt_model_id && !selected)
  const modeLabel = (modelType: string) =>
    t(modelType === "STT_REALTIME" ? "实时转写" : "录完转写")

  function updateTask(task: QuickTask) {
    onChange({
      ...value,
      quick_tasks: tasks.map((item, i) => (i === editing ? task : item)),
    })
  }

  async function generateTasks() {
    if (!onGenerate || disabled || generating || full) return
    setGenerating(true)
    try {
      const generated = await onGenerate()
      // Preserve edits made while waiting for the model, including other settings.
      const current = latest.current
      if (current.disabled) return
      const existing = current.value.quick_tasks ?? []
      const merged = [...existing]
      for (const task of generated) {
        if (merged.length >= TASK_LIMIT) break
        if (!merged.some((item) => item.title.trim() === task.title.trim()))
          merged.push(task)
      }
      if (merged.length > existing.length)
        current.onChange({ ...current.value, quick_tasks: merged })
    } finally {
      setGenerating(false)
    }
  }

  return (
    <>
      <AgentSettingsSection
        title={t("对话引导")}
        summary={
          tasks.length
            ? t("{value} 个引导问题", { value: tasks.length })
            : t("未配置")
        }
        icon={
          <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-indigo-500/10 text-indigo-700 dark:text-indigo-400">
            <MessageSquareTextIcon className="size-4" />
          </span>
        }
      >
        <div className="min-w-0 rounded-lg border border-input bg-muted/20 shadow-xs">
          {tasks.length > 0 && (
            <div className="flex min-w-0 flex-wrap gap-1.5 px-3 py-2">
              {tasks.map((task, index) => {
                const label =
                  task.title || t("问题 {value}", { value: index + 1 })
                return (
                  <Button
                    key={index}
                    type="button"
                    variant="outline"
                    size="sm"
                    className="max-w-full rounded-full aria-expanded:border-primary"
                    aria-label={t("编辑问题「{name}」", { name: label })}
                    aria-expanded={editing === index}
                    onClick={() => setEditing(editing === index ? null : index)}
                  >
                    <span className="truncate">{label}</span>
                  </Button>
                )
              })}
            </div>
          )}
          {active && (
            <div key={editing} className="grid min-w-0 gap-2 px-3 pb-3">
              <textarea
                autoFocus
                aria-label={t("引导问题")}
                placeholder={t("例如，帮我总结这份文件的要点。")}
                rows={2}
                maxLength={2000}
                required
                disabled={disabled}
                value={active.prompt}
                className="w-full resize-y rounded-lg border border-input bg-background px-3 py-2 text-sm leading-6 outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
                onChange={(event) => {
                  const prompt = event.target.value
                  const auto = active.title === questionTitle(active.prompt)
                  updateTask({
                    title: auto ? questionTitle(prompt) : active.title,
                    prompt,
                  })
                }}
              />
              <div className="flex min-w-0 items-start justify-between gap-2">
                <details className="min-w-0 flex-1 text-xs text-muted-foreground">
                  <summary className="w-fit cursor-pointer py-1.5">
                    {t("自定义按钮文字")}
                  </summary>
                  <Input
                    aria-label={t("按钮文字")}
                    placeholder={
                      questionTitle(active.prompt) || t("默认显示问题内容")
                    }
                    maxLength={32}
                    disabled={disabled}
                    defaultValue={
                      active.title === questionTitle(active.prompt)
                        ? ""
                        : active.title
                    }
                    onChange={(event) =>
                      updateTask({
                        ...active,
                        title:
                          event.target.value.trim() ||
                          questionTitle(active.prompt),
                      })
                    }
                  />
                </details>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t("删除问题")}
                  title={t("删除问题")}
                  disabled={disabled}
                  onClick={() => {
                    const remaining = tasks.filter((_, i) => i !== editing)
                    setEditing(null)
                    onChange({
                      ...value,
                      quick_tasks: remaining.length ? remaining : undefined,
                    })
                  }}
                >
                  <Trash2Icon />
                </Button>
              </div>
            </div>
          )}
          <div className="flex flex-wrap items-center gap-1 border-t px-2 py-1.5 first:border-t-0">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={disabled || full}
              onClick={() => {
                setEditing(tasks.length)
                onChange({
                  ...value,
                  quick_tasks: [...tasks, { title: "", prompt: "" }],
                })
              }}
            >
              <PlusIcon />
              {t("添加问题")}
            </Button>
            {onGenerate && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={disabled || generating || full}
                aria-busy={generating}
                onClick={generateTasks}
              >
                {generating ? (
                  <LoaderCircleIcon className="animate-spin motion-reduce:animate-none" />
                ) : (
                  <WandSparklesIcon />
                )}
                {t(generating ? "正在生成问题" : "AI 生成问题")}
              </Button>
            )}
          </div>
        </div>
        <p className="text-xs leading-5 text-muted-foreground">
          {t("最多添加 4 个问题。用户点击后可编辑再发送。")}
        </p>
      </AgentSettingsSection>
      <AgentSettingsSection
        title={t("语音交互")}
        summary={
          selected
            ? modeLabel(selected.model_type) + " · " + selected.name
            : t(unavailable ? "语音模型不可用" : "未开启")
        }
        icon={
          <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-rose-500/10 text-rose-700 dark:text-rose-400">
            <AudioLinesIcon className="size-4" />
          </span>
        }
      >
        <div className="grid min-w-0 gap-2">
          <span className="text-sm font-medium">{t("语音转文字")}</span>
          <FilterDropdown
            ariaLabel={t("语音模型")}
            disabled={disabled || (!available.length && !unavailable)}
            className="h-9 min-w-0"
            modal={false}
            value={value.stt_model_id ?? ""}
            options={[
              { value: "", label: t("未开启") },
              ...(unavailable
                ? [{ value: value.stt_model_id!, label: t("语音模型不可用") }]
                : []),
              ...available.map((model) => ({
                value: model.id,
                label: modeLabel(model.model_type) + " · " + model.name,
              })),
            ]}
            onChange={(id) => {
              const model = available.find((item) => item.id === id)
              if (id && !model) return
              onChange({
                ...value,
                tts_type: "NONE",
                stt_model_id: model?.id,
                stt_type: !model
                  ? "NONE"
                  : model.model_type === "STT_REALTIME"
                    ? "REALTIME"
                    : "RECORDING",
              })
            }}
          />
          <p className="text-xs leading-5 text-muted-foreground">
            {unavailable
              ? t("语音模型不可用，请检查配置或权限。")
              : !available.length
                ? t("请先在模型管理中添加语音转文字模型。")
                : t(
                    "实时转写会边说边显示文字，录完转写会在结束录音后上传。每次最多 60 秒。"
                  )}
          </p>
          {selected?.visibility === "personal" && (
            <p className="text-xs text-amber-700 dark:text-amber-400">
              {t("发布到工作空间前，请改用共享语音模型。")}
            </p>
          )}
        </div>
      </AgentSettingsSection>
    </>
  )
}
