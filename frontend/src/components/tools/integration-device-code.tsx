import { CopyButton } from "@/components/ui/copy-button"
import type { TFunction } from "@/i18n"
import type { IntegrationProvider } from "@/lib/api/integrations"

export function IntegrationDeviceCode({
  provider,
  code,
  t,
}: {
  provider: IntegrationProvider
  code?: string | null
  t: TFunction
}) {
  if (!code || (provider !== "github" && provider !== "notion")) return null
  return (
    <div className="flex flex-wrap items-center justify-center gap-3 rounded-lg bg-muted p-2">
      <code className="text-lg font-semibold tracking-wider break-all select-all">
        {code}
      </code>
      {provider === "github" && (
        <CopyButton value={code} label={t("复制一次性代码")} showLabel t={t} />
      )}
    </div>
  )
}
