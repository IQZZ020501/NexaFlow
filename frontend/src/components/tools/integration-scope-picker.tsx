"use client"

import * as React from "react"
import Image from "next/image"
import { ChevronRightIcon } from "lucide-react"

import { Button } from "@/components/ui/button"
import { useLanguage } from "@/contexts/language-provider"
import type { IntegrationCapability } from "@/lib/api/integrations"
import { integrationCatalog, integrationToolName } from "@/lib/integrations"
import { cn } from "@/lib/utils"

type Props = {
  capability: IntegrationCapability
  selected: string[]
  onChange: (operations: string[]) => void
  inputRef: (element: HTMLInputElement | null) => void
  onNavigate: (event: React.KeyboardEvent<HTMLInputElement>) => void
}

export function IntegrationScopePicker({
  capability: { provider, operations },
  selected,
  onChange,
  inputRef,
  onNavigate,
}: Props) {
  const { t } = useLanguage()
  const [expanded, setExpanded] = React.useState(false)
  const info = integrationCatalog.find((item) => item.provider === provider)!
  const name = t(info.name)
  const selectedSet = new Set(selected)
  const all = operations.map((item) => item.name)
  const checked = all.every((item) => selectedSet.has(item))
  const mixed = !checked && selected.length > 0
  const reads = operations.filter((item) => !item.write)
  const writes = operations.filter((item) => item.write)

  function toggleAll() {
    onChange(checked ? [] : all)
    if (!checked) setExpanded(true)
  }

  return (
    <div
      className={cn(
        "rounded-xl border border-border/70 p-3.5",
        selected.length && "border-foreground/20 bg-muted/40"
      )}
    >
      <div className="flex items-center gap-3">
        <input
          type="checkbox"
          className="size-5 shrink-0 cursor-pointer accent-foreground"
          ref={(element) => {
            inputRef(element)
            if (element) element.indeterminate = mixed
          }}
          aria-label={name}
          aria-checked={mixed ? "mixed" : checked}
          checked={checked}
          onChange={toggleAll}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault()
              toggleAll()
            } else onNavigate(event)
          }}
        />
        <button
          type="button"
          aria-expanded={expanded}
          className="flex min-w-0 flex-1 items-center gap-3 rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
          onClick={() => setExpanded(!expanded)}
        >
          <Image
            src={info.icon}
            alt=""
            width={24}
            height={24}
            className="mx-1.5 size-6 shrink-0 object-contain"
          />
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-medium">{name}</span>
            <span className="block text-xs text-muted-foreground">
              {t("使用当前用户的账号")}
            </span>
          </span>
          <span className="text-xs text-muted-foreground tabular-nums">
            {selected.length}/{all.length}
          </span>
          <ChevronRightIcon
            className={cn("size-4 shrink-0", expanded && "rotate-90")}
          />
        </button>
      </div>
      {expanded && (
        <div className="mt-3 space-y-3 border-t pt-2">
          <div className="flex flex-wrap gap-1">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => onChange(all)}
            >
              {t("全选")}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => onChange(reads.map((item) => item.name))}
            >
              {t("仅选只读操作")}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => onChange([])}
            >
              {t("清空")}
            </Button>
          </div>
          {[reads, writes].map(
            (group, index) =>
              group.length > 0 && (
                <fieldset key={index} className="min-w-0">
                  <legend className="mb-1 text-xs font-medium text-muted-foreground">
                    {t(index === 0 ? "只读操作" : "写入操作")}
                  </legend>
                  <div className="grid gap-x-3 sm:grid-cols-2">
                    {group.map(({ name: operation }) => (
                      <label
                        key={operation}
                        className="flex cursor-pointer items-center gap-2 py-1.5 text-sm"
                      >
                        <input
                          type="checkbox"
                          className="size-4 shrink-0 accent-foreground"
                          checked={selectedSet.has(operation)}
                          onChange={(event) => {
                            onChange(
                              event.target.checked
                                ? [...selected, operation]
                                : selected.filter((item) => item !== operation)
                            )
                          }}
                        />
                        {integrationToolName(`${provider}_${operation}`, t) ??
                          operation}
                      </label>
                    ))}
                  </div>
                </fieldset>
              )
          )}
        </div>
      )}
    </div>
  )
}
