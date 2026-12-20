"use client"

import type { AriaRole } from "react"
import { SearchIcon } from "lucide-react"

import { FilterDropdown } from "@/components/app/filter-dropdown"
import { Input } from "@/components/ui/input"
import { useLanguage } from "@/contexts/language-provider"
import type { ResourceSortKey } from "@/lib/resource-sort"
import { cn } from "@/lib/utils"

export function ResourceSearchInput({
  value,
  onChange,
  placeholder,
  role,
  className,
}: {
  value: string
  onChange: (value: string) => void
  placeholder: string
  role?: AriaRole
  className?: string
}) {
  return (
    <div className={cn("relative min-w-0 sm:w-[320px]", className)}>
      <SearchIcon className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
      <Input
        role={role}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        className="pl-9"
      />
    </div>
  )
}

export function ResourceSortDropdown({
  value,
  onChange,
}: {
  value: ResourceSortKey
  onChange: (value: ResourceSortKey) => void
}) {
  const { t } = useLanguage()
  return (
    <FilterDropdown
      ariaLabel={t("排序")}
      value={value}
      options={[
        { value: "updated_at", label: t("最近更新") },
        { value: "created_at", label: t("创建时间") },
        { value: "name", label: t("名称") },
      ]}
      className="h-9 sm:w-32"
      onChange={(next) => onChange(next as ResourceSortKey)}
    />
  )
}
