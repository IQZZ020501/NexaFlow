import type { ComponentPropsWithoutRef } from "react"
import { AlarmClockIcon } from "lucide-react"

export function AutomationIcon(props: ComponentPropsWithoutRef<"svg">) {
  return <AlarmClockIcon aria-hidden="true" focusable="false" {...props} />
}
