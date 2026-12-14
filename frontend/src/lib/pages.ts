import { BoxesIcon, BrainCircuitIcon, WrenchIcon } from "lucide-react"
import { AutomationIcon } from "@/components/automations/automation-icon"
import { KnowledgeIcon } from "@/components/knowledge/knowledge-icon"

import { type TFunction } from "@/i18n"

const pageDefinitions = [
  {
    key: "apps",
    label: "应用",
    icon: BoxesIcon,
  },
  {
    key: "automations",
    label: "自动化",
    icon: AutomationIcon,
  },
  {
    key: "knowledge",
    label: "知识库",
    icon: KnowledgeIcon,
  },
  {
    key: "models",
    label: "模型",
    icon: BrainCircuitIcon,
  },
  {
    key: "tools",
    label: "工具",
    icon: WrenchIcon,
  },
] as const

/** Build localized labels and icons for desktop and mobile navigation. */
export function getPages(t: TFunction) {
  return pageDefinitions.map((page) => ({ ...page, label: t(page.label) }))
}

export type PageKey = (typeof pageDefinitions)[number]["key"] | "system"
