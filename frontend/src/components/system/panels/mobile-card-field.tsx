import { cn } from "@/lib/utils"

export function MobileCardField({
  label,
  value,
  breakAll = false,
}: {
  label: string
  value: string
  breakAll?: boolean
}) {
  return (
    <div className="flex min-w-0 items-start gap-1.5">
      <dt className="shrink-0 text-muted-foreground">{label}</dt>
      <dd
        className={cn("min-w-0 flex-1", breakAll ? "break-all" : "truncate")}
        title={value}
      >
        {value}
      </dd>
    </div>
  )
}
