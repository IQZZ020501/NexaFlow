"use client"

import { useState } from "react"
import { MinusIcon, PlusIcon } from "lucide-react"
import type { TFunction } from "@/i18n"

export function WorkflowNumberField({
  id,
  label,
  variant,
  value,
  min,
  max,
  step = 1,
  readOnly,
  onChange,
  t,
}: {
  id: string
  label: string
  variant?: "knowledge" | "reranker"
  value: number
  min: number
  max: number
  step?: number
  readOnly: boolean
  onChange: (value: number) => void
  t: TFunction
}) {
  const [isCleared, setIsCleared] = useState(false)
  const updateValue = (next: number) =>
    onChange(Math.min(max, Math.max(min, Number(next.toFixed(10)))))

  const rowClass =
    variant === "knowledge"
      ? "grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 text-xs"
      : variant === "reranker"
        ? "flex items-center justify-between gap-3 text-xs"
        : "flex items-center justify-between gap-2 text-xs font-medium"

  return (
    <div className={rowClass}>
      <label htmlFor={id} className={variant && "text-muted-foreground"}>
        {label}
      </label>
      <div className="grid h-8 w-20 grid-cols-[minmax(0,1fr)_1.25rem] overflow-hidden rounded-lg border border-input bg-transparent shadow-xs max-sm:h-10 max-sm:w-40 max-sm:grid-cols-[minmax(0,1fr)_5rem] dark:bg-input/30">
        <input
          id={id}
          className="min-w-0 appearance-none bg-transparent px-1 text-center text-xs outline-none focus-visible:bg-accent/50 max-sm:text-base [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
          type="number"
          min={min}
          max={max}
          step={step}
          value={isCleared && !readOnly ? "" : value}
          readOnly={readOnly}
          onChange={(event) => {
            const raw = event.target.value
            setIsCleared(!raw)
            if (raw) updateValue(Number(raw))
          }}
          onBlur={() => setIsCleared(false)}
        />
        <div className="grid grid-rows-2 border-l border-input max-sm:grid-cols-2 max-sm:grid-rows-1">
          <button
            type="button"
            className="grid place-items-center text-muted-foreground transition-colors enabled:hover:bg-accent enabled:hover:text-foreground disabled:cursor-not-allowed disabled:opacity-30"
            aria-label={t("增加数值")}
            title={t("增加数值")}
            disabled={readOnly || value >= max}
            onClick={() => updateValue(value + step)}
          >
            <PlusIcon className="size-2.5 max-sm:size-4" />
          </button>
          <button
            type="button"
            className="grid place-items-center border-t border-input text-muted-foreground transition-colors enabled:hover:bg-accent enabled:hover:text-foreground disabled:cursor-not-allowed disabled:opacity-30 max-sm:border-t-0 max-sm:border-l"
            aria-label={t("减少数值")}
            title={t("减少数值")}
            disabled={readOnly || value <= min}
            onClick={() => updateValue(value - step)}
          >
            <MinusIcon className="size-2.5 max-sm:size-4" />
          </button>
        </div>
      </div>
    </div>
  )
}
