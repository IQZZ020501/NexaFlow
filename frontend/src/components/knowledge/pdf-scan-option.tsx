"use client"

import * as React from "react"
import { useLanguage } from "@/contexts/language-provider"
import { cn } from "@/lib/utils"

export function isPdfFile(filename: string) {
  return filename.trim().toLowerCase().endsWith(".pdf")
}

export function PdfScanOption({
  checked,
  disabled,
  onChange,
}: {
  checked: boolean
  disabled: boolean
  onChange: (checked: boolean) => void
}) {
  const { t } = useLanguage()
  const descriptionId = React.useId()
  return (
    <div className="space-y-1">
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-describedby={descriptionId}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className="flex min-h-9 w-full cursor-pointer items-center justify-between gap-3 rounded-md text-left text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
      >
        {t("识别 PDF 扫描页")}
        <span
          className={cn(
            "flex h-5 w-9 shrink-0 items-center rounded-full transition-colors",
            checked ? "bg-primary" : "bg-muted-foreground/35"
          )}
        >
          <span
            className={cn(
              "size-4 rounded-full bg-background shadow-sm transition-transform",
              checked ? "translate-x-[18px]" : "translate-x-0.5"
            )}
          />
        </span>
      </button>
      <p id={descriptionId} className="text-xs leading-5 text-muted-foreground">
        {t("仅对无文本的页面调用已配置的视觉模型，可能产生费用。")}
      </p>
    </div>
  )
}
