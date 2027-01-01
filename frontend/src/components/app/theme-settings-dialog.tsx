"use client"

import { useId } from "react"
import {
  BotIcon,
  BoxesIcon,
  CheckIcon,
  PlusIcon,
  RotateCcwIcon,
  WorkflowIcon,
  WrenchIcon,
  XIcon,
  type LucideIcon,
} from "lucide-react"

import { KnowledgeIcon } from "@/components/knowledge/knowledge-icon"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { useLanguage } from "@/contexts/language-provider"
import { useOptionalSession } from "@/contexts/session-context"
import { useTheme } from "@/contexts/theme-provider"
import type { TranslationKey } from "@/i18n"
import {
  contentWidthOptions,
  DEFAULT_PALETTE,
  densityOptions,
  fontOptions,
  layoutOptions,
  paletteOptions,
  radiusOptions,
  sidebarOptions,
  themeOptions,
} from "@/lib/theme-options"
import { cn } from "@/lib/utils"

/** Scale the workspace's actual spacing and control tokens into a single live preview. */
function WorkspacePreview() {
  const { t } = useLanguage()
  const { sidebar, contentWidth } = useTheme()

  return (
    <div
      aria-hidden="true"
      className="pointer-events-none flex min-h-38 rounded-xl bg-muted p-3 select-none"
    >
      <div className="flex flex-1 rounded-lg border bg-background p-[calc(var(--theme-page-padding)*0.4)] shadow-sm">
        <div
          className={cn(
            "mx-auto flex w-full gap-[calc(var(--theme-page-gap)*0.5)]",
            contentWidth === "centered" && "w-[82%] min-w-[min(100%,14rem)]"
          )}
        >
          <div
            className={cn(
              "flex w-10 shrink-0 flex-col items-center justify-center gap-[calc(var(--theme-density-gap)*0.5)] text-muted-foreground",
              sidebar === "floating" && "rounded-lg border bg-card shadow-sm",
              sidebar === "sidebar" && "border-r bg-muted/50"
            )}
          >
            <span className="flex size-6 items-center justify-center rounded-md bg-primary/10 text-primary">
              <BoxesIcon className="size-3.5" />
            </span>
            <KnowledgeIcon className="size-3.5" />
            <WrenchIcon className="size-3.5" />
          </div>
          <div className="flex min-w-0 flex-1 flex-col gap-[calc(var(--theme-page-gap)*0.5)]">
            <div className="flex items-center justify-between gap-1">
              <span className="text-sm font-semibold">{t("应用")}</span>
              <span className="flex h-[calc(var(--theme-control-default-height)*0.7)] items-center gap-1 rounded-md bg-primary px-2 text-[0.6875rem] font-medium text-primary-foreground">
                <PlusIcon className="size-3" />
                {t("新建")}
              </span>
            </div>
            <div className="grid flex-1 grid-cols-2 gap-[calc(var(--theme-page-gap)*0.5)]">
              {[
                { icon: BotIcon, label: t("Agent") },
                { icon: WorkflowIcon, label: t("工作流") },
              ].map(({ icon: Icon, label }) => (
                <div
                  key={label}
                  className="flex flex-col items-center justify-center gap-1 rounded-lg border bg-card py-1 text-[0.6875rem] font-medium text-card-foreground"
                >
                  <Icon className="size-5 text-primary" />
                  {label}
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

function PalettePicker() {
  const { t } = useLanguage()
  const { palette, setPalette } = useTheme()
  const notify = useOptionalSession()?.notify
  const id = useId()

  return (
    <section className="space-y-2">
      <div className="flex items-center justify-between">
        <h3 id={id} className="text-sm font-medium">
          {t("颜色预设")}
        </h3>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          className="-mr-2 text-muted-foreground"
          onClick={() => {
            setPalette(DEFAULT_PALETTE)
            notify?.("success", t("已恢复默认配色"))
          }}
        >
          <RotateCcwIcon aria-hidden="true" />
          {t("恢复默认配色")}
        </Button>
      </div>
      <div
        role="radiogroup"
        aria-labelledby={id}
        className="grid grid-cols-5 gap-y-2"
      >
        {paletteOptions.map(({ value, labelKey }) => (
          <label
            key={value}
            className="group relative flex cursor-pointer flex-col items-center gap-1.5 rounded-md py-1 text-center text-xs text-muted-foreground hover:text-foreground has-checked:font-medium has-checked:text-foreground has-focus-visible:outline-2 has-focus-visible:outline-primary"
          >
            <input
              className="sr-only"
              type="radio"
              name={id}
              value={value}
              checked={palette === value}
              onChange={() => setPalette(value)}
            />
            <span
              aria-hidden="true"
              data-palette={value}
              className="grid h-6 w-12 max-w-[85%] grid-cols-[2fr_1fr_1fr] overflow-hidden rounded-full ring-1 ring-border group-hover:ring-foreground/40 group-has-checked:ring-2 group-has-checked:ring-primary group-has-checked:ring-offset-2 group-has-checked:ring-offset-background"
            >
              <span className="grid place-items-center bg-primary text-primary-foreground">
                {palette === value && (
                  <CheckIcon className="size-3.5" strokeWidth={3} />
                )}
              </span>
              <span className="bg-muted" />
              <span className="bg-background" />
            </span>
            <span className="max-w-full wrap-anywhere">{t(labelKey)}</span>
          </label>
        ))}
      </div>
    </section>
  )
}

function SegmentedSetting<T extends string>({
  label,
  options,
  value,
  onChange,
  prominent = false,
}: {
  label: string
  options: { value: T; labelKey: TranslationKey; icon?: LucideIcon }[]
  value: T
  onChange: (value: T) => void
  prominent?: boolean
}) {
  const { t } = useLanguage()
  const id = useId()

  return (
    <div
      className={cn(
        !prominent &&
          "grid items-center gap-1.5 @min-[22rem]:grid-cols-[6.25rem_minmax(0,1fr)] @min-[22rem]:gap-2"
      )}
    >
      <h3 id={id} className={prominent ? "sr-only" : "text-sm font-medium"}>
        {label}
      </h3>
      <div
        role="radiogroup"
        aria-labelledby={id}
        className="grid auto-cols-fr grid-flow-col rounded-lg bg-muted p-0.5"
      >
        {options.map(({ value: choice, labelKey, icon: Icon }) => (
          <label
            key={choice}
            className={cn(
              "relative flex min-h-10 cursor-pointer items-center justify-center gap-1.5 rounded-md px-0.5 text-center text-xs font-medium text-muted-foreground select-none hover:text-foreground has-focus-visible:z-10 has-focus-visible:outline-2 has-focus-visible:outline-primary sm:min-h-8",
              prominent
                ? "text-sm has-checked:bg-primary has-checked:text-primary-foreground sm:min-h-9"
                : "has-checked:bg-background has-checked:text-foreground has-checked:shadow-sm has-checked:ring-1 has-checked:ring-foreground/10",
              choice === "sans" && "font-sans",
              choice === "serif" && "font-serif"
            )}
          >
            <input
              type="radio"
              className="sr-only"
              name={id}
              value={choice}
              checked={choice === value}
              onChange={() => onChange(choice)}
            />
            {Icon && <Icon className="size-4" aria-hidden="true" />}
            {t(labelKey)}
          </label>
        ))}
      </div>
    </div>
  )
}

type ThemeSettingsDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
}

export function ThemeSettingsDialog({
  open,
  onOpenChange,
}: ThemeSettingsDialogProps) {
  const { t } = useLanguage()
  const {
    theme,
    setTheme,
    font,
    setFont,
    radius,
    setRadius,
    density,
    setDensity,
    sidebar,
    setSidebar,
    layout,
    setLayout,
    contentWidth,
    setContentWidth,
  } = useTheme()

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        side="right"
        className="flex flex-col gap-0 overflow-hidden p-0 sm:max-w-md"
      >
        <DialogHeader className="shrink-0 flex-row items-center justify-between px-4 pt-[max(0.75rem,env(safe-area-inset-top))] pb-3 sm:px-5">
          <DialogTitle className="text-base">{t("主题设置")}</DialogTitle>
          <DialogDescription className="sr-only">
            {t("调整外观和布局以适应您的偏好。")}
          </DialogDescription>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="-mr-1 text-muted-foreground"
            aria-label={t("关闭")}
            title={t("关闭")}
            onClick={() => onOpenChange(false)}
          >
            <XIcon aria-hidden="true" />
          </Button>
        </DialogHeader>
        <div className="@container min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 sm:px-5 [@media(min-height:34rem)]:scroll-pt-44">
          <div className="top-0 z-10 bg-background pb-4 [@media(min-height:34rem)]:sticky">
            <WorkspacePreview />
          </div>
          <div className="space-y-4 pb-5">
            <SegmentedSetting
              prominent
              label={t("主题")}
              options={themeOptions}
              value={theme}
              onChange={setTheme}
            />
            <PalettePicker />
            <div className="space-y-3 border-t pt-4">
              <SegmentedSetting
                label={t("字体")}
                options={fontOptions}
                value={font}
                onChange={setFont}
              />
              <SegmentedSetting
                label={t("圆角")}
                options={radiusOptions}
                value={radius}
                onChange={setRadius}
              />
              <SegmentedSetting
                label={t("密度")}
                options={densityOptions}
                value={density}
                onChange={setDensity}
              />
            </div>
            <div className="space-y-3 border-t pt-4">
              <SegmentedSetting
                label={t("侧边栏")}
                options={sidebarOptions}
                value={sidebar}
                onChange={setSidebar}
              />
              <SegmentedSetting
                label={t("布局")}
                options={layoutOptions}
                value={layout}
                onChange={setLayout}
              />
              <SegmentedSetting
                label={t("内容宽度")}
                options={contentWidthOptions}
                value={contentWidth}
                onChange={setContentWidth}
              />
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
