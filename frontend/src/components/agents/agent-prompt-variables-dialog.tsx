"use client"

import * as React from "react"
import { PlusIcon, XIcon } from "lucide-react"

import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { IconButton } from "@/components/ui/icon-button"
import { Input } from "@/components/ui/input"
import type { TFunction } from "@/i18n"
import {
  maxPromptVariables,
  promptVariablesError,
} from "@/lib/agent-prompt-variables"
import type { AgentInteractionConfig } from "@/lib/api/agents"

type PromptVariables = NonNullable<AgentInteractionConfig["variables"]>

export function AgentPromptVariablesDialog({
  variables,
  readOnly,
  onApply,
  onClose,
  t,
}: {
  variables: PromptVariables
  readOnly: boolean
  onApply: (variables: PromptVariables) => void
  onClose: () => void
  t: TFunction
}) {
  const [draft, setDraft] = React.useState<PromptVariables>(() =>
    readOnly || variables.length ? variables : [{ name: "", value: "" }]
  )
  const [submitted, setSubmitted] = React.useState(false)
  const error = promptVariablesError(draft, t)
  const errorId = React.useId()

  function update(index: number, field: "name" | "value", value: string) {
    setDraft((current) =>
      current.map((item, i) =>
        index === i ? { ...item, [field]: value } : item
      )
    )
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-xl grid-cols-1 max-sm:p-4">
        <DialogHeader>
          <DialogTitle>{t("管理自定义变量")}</DialogTitle>
          <DialogDescription>
            {t("在系统提示词或行为限制中引用后才会生效。请勿填入密钥。")}
          </DialogDescription>
        </DialogHeader>
        <div className="-mx-1 grid max-h-[48dvh] gap-2 overflow-y-auto overscroll-contain p-1">
          {readOnly && !draft.length && (
            <p className="text-sm text-muted-foreground">{t("暂无数据")}</p>
          )}
          {draft.map((item, index) => {
            const issue = submitted && error?.index === index ? error : null
            return (
              <div key={index} className="flex items-center gap-2">
                <div className="grid min-w-0 flex-1 gap-2 sm:grid-cols-[1fr_2fr]">
                  <Input
                    aria-label={t("变量名")}
                    placeholder={t("变量名")}
                    aria-invalid={issue?.invalidName}
                    aria-describedby={issue?.invalidName ? errorId : undefined}
                    readOnly={readOnly}
                    value={item.name}
                    maxLength={32}
                    onChange={(event) =>
                      update(index, "name", event.target.value)
                    }
                  />
                  <Input
                    aria-label={t("变量值")}
                    placeholder={t("变量值")}
                    aria-invalid={issue?.invalidValue}
                    aria-describedby={issue?.invalidValue ? errorId : undefined}
                    readOnly={readOnly}
                    value={item.value}
                    maxLength={500}
                    onChange={(event) =>
                      update(index, "value", event.target.value)
                    }
                  />
                </div>
                {!readOnly && (
                  <IconButton
                    label={t("移除变量 {value}", { value: index + 1 })}
                    onClick={() =>
                      setDraft(draft.filter((_, i) => i !== index))
                    }
                  >
                    <XIcon />
                  </IconButton>
                )}
              </div>
            )
          })}
          {!readOnly && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="justify-self-start"
              disabled={draft.length >= maxPromptVariables}
              onClick={() => setDraft([...draft, { name: "", value: "" }])}
            >
              <PlusIcon />
              {t("添加变量")}
            </Button>
          )}
        </div>
        {submitted && error && (
          <p id={errorId} role="alert" className="text-sm text-destructive">
            {error.message}
          </p>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            {t(readOnly ? "关闭" : "取消")}
          </Button>
          {!readOnly && (
            <Button
              type="button"
              onClick={() => {
                if (error) setSubmitted(true)
                else onApply(draft)
              }}
            >
              {t("确认")}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
