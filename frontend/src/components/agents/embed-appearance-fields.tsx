import { Button } from "@/components/ui/button"
import { useLanguage } from "@/contexts/language-provider"
import type { EmbedAppearance } from "./embed-snippet"

export function EmbedOptions<T extends string>({
  label,
  value,
  choices,
  onChange,
}: {
  label: string
  value: T
  choices: [T, string][]
  onChange: (next: T) => void
}) {
  return (
    <div
      role="group"
      aria-label={label}
      className="grid items-center gap-2 font-medium @xs:grid-cols-[5.5rem_minmax(0,1fr)]"
    >
      <span>{label}</span>
      <div className="grid auto-cols-fr grid-flow-col gap-0.5 rounded-lg bg-muted p-[3px]">
        {choices.map(([key, text]) => (
          <Button
            key={key}
            type="button"
            size="xs"
            variant="ghost"
            className="h-auto min-h-7 min-w-0 px-1 py-1 text-center leading-4 whitespace-normal text-muted-foreground aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-xs"
            aria-pressed={value === key}
            onClick={() => onChange(key)}
          >
            {text}
          </Button>
        ))}
      </div>
    </div>
  )
}

export function EmbedAppearanceFields({
  appearance,
  setAppearance,
  useAgentAppearance,
}: {
  appearance: EmbedAppearance
  setAppearance: (next: EmbedAppearance) => void
  useAgentAppearance: boolean
}) {
  const { t } = useLanguage()
  const widget = appearance.mode === "widget"
  return (
    <div className="space-y-3.5 border-t pt-5">
      <EmbedOptions
        label={t("嵌入方式")}
        value={appearance.mode}
        choices={[
          ["iframe", t("页面内嵌")],
          ["widget", t("悬浮窗口")],
        ]}
        onChange={(mode) => setAppearance({ ...appearance, mode })}
      />
      <EmbedOptions
        label={t("主题")}
        value={appearance.theme}
        choices={[
          ["auto", t("跟随系统")],
          ["light", t("浅色")],
          ["dark", t("深色")],
        ]}
        onChange={(theme) => setAppearance({ ...appearance, theme })}
      />
      {!useAgentAppearance && (
        <label className="grid cursor-pointer grid-cols-[5.5rem_minmax(0,1fr)] items-center gap-2 font-medium">
          {t("主题色")}
          <span className="relative flex h-8 items-center gap-2.5 rounded-lg border border-input px-2 font-mono text-xs font-normal uppercase focus-within:ring-2 focus-within:ring-ring">
            <span
              className="size-5 rounded-md border border-black/10"
              style={{ backgroundColor: appearance.color }}
            />
            {appearance.color}
            <input
              type="color"
              aria-label={t("主题色")}
              className="absolute inset-0 size-full cursor-pointer opacity-0"
              value={appearance.color}
              onChange={(event) =>
                setAppearance({
                  ...appearance,
                  color: event.target.value,
                })
              }
            />
          </span>
        </label>
      )}
      {widget && (
        <EmbedOptions
          label={t("位置")}
          value={appearance.position}
          choices={[
            ["bottom-left", t("左下角")],
            ["bottom-right", t("右下角")],
          ]}
          onChange={(position) => setAppearance({ ...appearance, position })}
        />
      )}
      {(["width", "height"] as const).map((dimension) => {
        const width = dimension === "width"
        if (width && !widget) return null
        const label = t(width ? "宽度（像素）" : "高度（像素）")
        const min = width ? 300 : 360
        const max = width ? 720 : 960
        const value = appearance[dimension]
        const fill = ((value - min) / (max - min)) * 100
        return (
          <label
            key={dimension}
            className="grid grid-cols-[5.5rem_minmax(0,1fr)_2.75rem] items-center gap-2 font-medium"
          >
            <span>{label}</span>
            <input
              type="range"
              className="h-7 w-full min-w-0 cursor-pointer appearance-none rounded-md bg-center bg-no-repeat outline-none focus-visible:ring-2 focus-visible:ring-ring [&::-moz-range-thumb]:size-3.5 [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border-2 [&::-moz-range-thumb]:border-primary [&::-moz-range-thumb]:bg-background [&::-webkit-slider-thumb]:size-3.5 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:border-2 [&::-webkit-slider-thumb]:border-primary [&::-webkit-slider-thumb]:bg-background"
              style={{
                backgroundImage: `linear-gradient(to right, var(--primary) ${fill}%, var(--muted) ${fill}%)`,
                backgroundSize: "100% 4px",
              }}
              aria-label={label}
              min={min}
              max={max}
              value={value}
              onChange={(event) =>
                setAppearance({
                  ...appearance,
                  [dimension]: Number(event.target.value),
                })
              }
            />
            <span className="rounded-md border border-input py-1 text-center text-xs font-normal tabular-nums">
              {value}
            </span>
          </label>
        )
      })}
    </div>
  )
}
