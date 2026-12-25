"use client"

import * as React from "react"
import {
  BracesIcon,
  LoaderCircleIcon,
  SettingsIcon,
  SlidersHorizontalIcon,
  WandSparklesIcon,
} from "lucide-react"
import { Popover } from "radix-ui"

import { Button } from "@/components/ui/button"
import { FieldLabel } from "@/components/ui/field"
import { IconButton } from "@/components/ui/icon-button"
import { useSession } from "@/contexts/session-context"
import { builtinPromptVariables } from "@/lib/agent-prompt-variables"
import { cn } from "@/lib/utils"
import type { AgentBasicFieldsProps } from "./agent-basic-fields"
import { AgentPromptVariablesDialog } from "./agent-prompt-variables-dialog"

const builtinLabels = {
  current_time: "当前时间（北京时间）",
  username: "登录用户名",
  workspace: "工作空间名称",
} as const

function variablePrefix(input: HTMLTextAreaElement) {
  if (input.selectionStart !== input.selectionEnd) return null
  return /\{\{[ \t]*([A-Za-z][A-Za-z0-9_]{0,31})?$/.exec(
    input.value.slice(0, input.selectionStart)
  )
}

type PromptProps = Pick<
  AgentBasicFieldsProps,
  "form" | "setForm" | "t" | "readOnly"
> & {
  generating: boolean
  onGenerate: () => void
}

export function AgentPromptEditor({
  form,
  setForm,
  t,
  readOnly,
  generating,
  onGenerate,
}: PromptProps) {
  const { notify } = useSession()
  const editor = React.useRef<HTMLTextAreaElement>(null)
  const trigger = React.useRef<HTMLButtonElement>(null)
  const hasFocused = React.useRef(false)
  const listId = React.useId()
  const [mode, setMode] = React.useState<"menu" | "typing" | "manage" | null>(
    null
  )
  const [query, setQuery] = React.useState("")
  const [active, setActive] = React.useState(0)
  const variables = form.interactionConfig.variables ?? []
  const typing = mode === "typing"
  const matches = (name: string) =>
    !typing || name.toLowerCase().startsWith(query)
  const builtins = builtinPromptVariables.filter(matches)
  const custom = variables.filter(({ name }) => matches(name))
  const names = [...builtins, ...custom.map(({ name }) => name)]
  const open = !generating && (mode === "menu" || (typing && names.length > 0))

  function updatePrompt(instructions: string) {
    setForm((current) => ({ ...current, instructions }))
  }

  function insert(name: string) {
    const input = editor.current
    if (!input || input.disabled) return
    const prefix = variablePrefix(input)
    const append = !hasFocused.current && !input.selectionEnd
    let end = append ? input.value.length : input.selectionEnd
    const start = prefix?.index ?? (append ? end : input.selectionStart)
    // Completing inside an existing token also replaces its remaining name and braces.
    if (prefix) {
      const suffix = /^[A-Za-z0-9_]*[ \t]*\}\}/.exec(input.value.slice(end))
      end += suffix?.[0].length ?? 0
    }
    const token = "{{" + name + "}}"
    if (input.value.length - (end - start) + token.length > input.maxLength) {
      notify("error", t("插入后将超过 8000 个字符，请先缩短提示词。"))
      return
    }
    input.setRangeText(token, start, end, "end")
    updatePrompt(input.value)
    setMode(null)
    input.focus()
    const caret = start + token.length
    input.setSelectionRange(caret, caret)
  }

  function onKeyDown(event: React.KeyboardEvent) {
    if (!open || event.nativeEvent.isComposing) return
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault()
      const offset = event.key === "ArrowDown" ? 1 : -1
      const next = (active + offset + names.length) % names.length
      const option = document.getElementById(listId + next)
      setActive(next)
      if (typing) option?.scrollIntoView({ block: "nearest" })
      else option?.focus()
    } else if (typing && event.key === "Enter") {
      event.preventDefault()
      insert(names[active])
    } else if (
      typing &&
      ["Escape", "Tab", "ArrowLeft", "ArrowRight", "Home", "End"].includes(
        event.key
      )
    ) {
      setMode(null)
    }
  }

  function option(name: string, label?: string) {
    const index = names.indexOf(name)
    const selected = typing && index === active
    return (
      <button
        key={name}
        id={listId + index}
        type="button"
        role="option"
        aria-selected={selected}
        disabled={readOnly}
        onFocus={() => setActive(index)}
        className={cn(
          "flex min-h-9 w-full items-center justify-between gap-3 rounded-md px-2 py-1.5 text-left text-sm outline-none hover:bg-accent focus-visible:bg-accent disabled:opacity-60",
          selected && "bg-accent"
        )}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => insert(name)}
      >
        {label && <span>{label}</span>}
        <code className="min-w-0 truncate text-xs text-muted-foreground">
          {"{{" + name + "}}"}
        </code>
      </button>
    )
  }

  return (
    <section className="rounded-xl border bg-background p-4 shadow-xs">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <SlidersHorizontalIcon className="size-4 text-muted-foreground" />
        <FieldLabel htmlFor="agent-instructions">{t("系统提示词")}</FieldLabel>
        <Popover.Root
          open={open}
          onOpenChange={(value) => setMode(value ? "menu" : null)}
        >
          <Popover.Trigger asChild>
            <Button
              ref={trigger}
              type="button"
              variant="ghost"
              size="sm"
              className="ml-auto text-muted-foreground"
              disabled={generating}
            >
              <BracesIcon />
              {t("插入变量")}
            </Button>
          </Popover.Trigger>
          {typing && <Popover.Anchor virtualRef={editor} />}
          <Popover.Portal>
            <Popover.Content
              align={typing ? "start" : "end"}
              sideOffset={6}
              collisionPadding={12}
              aria-label={t("插入变量")}
              className="z-50 flex max-h-(--radix-popover-content-available-height) w-80 max-w-[calc(100vw-1.5rem)] flex-col rounded-xl border bg-popover p-1 text-popover-foreground shadow-md"
              onOpenAutoFocus={(event) => {
                if (typing) event.preventDefault()
              }}
              onCloseAutoFocus={(event) => event.preventDefault()}
              onEscapeKeyDown={() => {
                if (!typing) trigger.current?.focus()
              }}
            >
              <div
                id={listId}
                role="listbox"
                onKeyDown={onKeyDown}
                aria-label={t("插入变量")}
                className="max-h-72 overflow-y-auto overscroll-contain"
              >
                {builtins.length > 0 && (
                  <div role="group" aria-label={t("内置变量")}>
                    <p className="px-2 py-1.5 text-xs font-medium text-muted-foreground">
                      {t("内置变量")}
                    </p>
                    {builtins.map((name) =>
                      option(name, t(builtinLabels[name]))
                    )}
                  </div>
                )}
                {custom.length > 0 && (
                  <div role="group" aria-label={t("自定义变量")}>
                    <p className="px-2 py-1.5 text-xs font-medium text-muted-foreground">
                      {t("自定义变量")}
                    </p>
                    {custom.map(({ name }) => option(name))}
                  </div>
                )}
              </div>
              <div className="mt-1 border-t pt-1">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="w-full justify-start"
                  onClick={() => setMode("manage")}
                >
                  <SettingsIcon />
                  {t("管理自定义变量")}
                </Button>
              </div>
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>
      </div>
      <div className="relative">
        <textarea
          id="agent-instructions"
          ref={editor}
          value={form.instructions}
          onFocus={() => {
            hasFocused.current = true
          }}
          onChange={(event) => {
            const input = event.currentTarget
            updatePrompt(input.value)
            const prefix = variablePrefix(input)
            setMode(prefix ? "typing" : null)
            setQuery(prefix?.[1]?.toLowerCase() ?? "")
            setActive(0)
          }}
          onKeyDown={onKeyDown}
          aria-autocomplete="list"
          aria-controls={open ? listId : undefined}
          aria-activedescendant={open && typing ? listId + active : undefined}
          aria-describedby="agent-instructions-help"
          className="min-h-44 w-full resize-y rounded-lg border border-input bg-muted/20 px-3 py-3 pr-14 pb-14 text-sm leading-6 shadow-xs transition-[color,box-shadow] outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:bg-background focus-visible:ring-3 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50 dark:bg-input/20"
          placeholder={t("描述 Agent 的角色、回答方式和约束。")}
          maxLength={8000}
          rows={7}
          disabled={readOnly || generating}
        />
        <IconButton
          label={t(generating ? "正在生成系统提示词" : "AI 生成系统提示词")}
          className="absolute right-4 bottom-4 border border-border bg-background text-violet-600 shadow-xs hover:bg-violet-50 hover:text-violet-700 dark:hover:bg-violet-950/40"
          disabled={
            readOnly || generating || !form.modelId || !form.instructions.trim()
          }
          onClick={onGenerate}
        >
          {generating ? (
            <LoaderCircleIcon className="size-4 animate-spin" />
          ) : (
            <WandSparklesIcon className="size-4" />
          )}
        </IconButton>
      </div>
      <p
        id="agent-instructions-help"
        className="mt-1.5 text-xs leading-5 text-muted-foreground"
      >
        {t("输入 {{ 可插入变量，运行时会自动替换为实际值。")}
      </p>
      {mode === "manage" && (
        <AgentPromptVariablesDialog
          t={t}
          variables={variables}
          readOnly={readOnly}
          onClose={() => {
            setMode(null)
            trigger.current?.focus()
          }}
          onApply={(next) => {
            setForm((current) => ({
              ...current,
              interactionConfig: {
                ...current.interactionConfig,
                variables: next,
              },
            }))
            setMode("menu")
          }}
        />
      )}
    </section>
  )
}
