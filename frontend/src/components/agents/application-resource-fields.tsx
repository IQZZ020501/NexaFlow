import { FilterDropdown } from "@/components/app/filter-dropdown"
import { Field, FieldLabel } from "@/components/ui/field"
import type { TFunction } from "@/i18n"
import { listAllAgentSkills } from "@/lib/api/agent-skills"
import {
  listAllAgents,
  type ApplicationResource,
  type ApplicationResourceMapping,
} from "@/lib/api/agents"
import { listAllKnowledgeBases } from "@/lib/api/knowledge"
import type { RegisteredModel } from "@/lib/api/llm"
import { listAllTools } from "@/lib/api/tools"
import type { AccessToken } from "@/lib/api-client"
import { toolDisplayName, toolSourceDisplayName } from "@/lib/tool-display"

const kindLabels = {
  knowledge_base: "知识库",
  tool: "工具",
  skill: "技能",
  agent: "Agent",
  llm: "大语言模型",
  reranker: "重排模型",
  stt: "录完转写",
  stt_realtime: "实时转写",
} as const

type Target = { value: string; label: string; version?: string | null }

export type ResourceChoice = {
  source: ApplicationResource
  targets: Target[]
  selected?: Target
}

export function modelOptions(
  models: RegisteredModel[],
  type: "LLM" | "IMAGE" | "RERANKER" | "STT" | "STT_REALTIME",
  t: TFunction
) {
  return models
    .filter((model) => model.status === "active" && model.model_type === type)
    .map((model) => ({
      label: `${model.name} · ${t(model.visibility === "personal" ? "仅自己" : "工作空间共享")}`,
      value: model.id,
    }))
}

export async function loadResourceChoices(
  resources: ApplicationResource[],
  token: AccessToken,
  workspaceId: string,
  models: RegisteredModel[],
  t: TFunction
): Promise<ResourceChoice[]> {
  const kinds = new Set(resources.map((resource) => resource.kind))
  const [bases, tools, skills, agents] = await Promise.all([
    kinds.has("knowledge_base")
      ? listAllKnowledgeBases(token, workspaceId)
      : [],
    kinds.has("tool") ? listAllTools(token, workspaceId) : [],
    kinds.has("skill") ? listAllAgentSkills(token, workspaceId) : [],
    kinds.has("agent") ? listAllAgents(token, workspaceId) : [],
  ])
  const active = (item: { status: string; workspace_id: string }) =>
    item.workspace_id === workspaceId && item.status === "active"
  const targets: Record<ApplicationResource["kind"], Target[]> = {
    llm: modelOptions(models, "LLM", t),
    reranker: modelOptions(models, "RERANKER", t),
    stt: modelOptions(models, "STT", t),
    stt_realtime: modelOptions(models, "STT_REALTIME", t),
    knowledge_base: bases
      .filter((base) => active(base) && base.permission !== "none")
      .map((base) => ({ value: base.id, label: base.name })),
    tool: tools
      .filter(
        (tool) =>
          active(tool) &&
          tool.can_use &&
          tool.current_version_id &&
          tool.availability === "available" &&
          tool.policy_mode !== "disabled"
      )
      .map((tool) => ({
        value: tool.id,
        label: `${toolSourceDisplayName(tool.source, t)} · ${toolDisplayName(tool, t)}`,
        version: tool.current_version_id,
      })),
    skill: skills
      .filter(
        (skill) =>
          active(skill) && skill.can_use && skill.current_published_version_id
      )
      .map((skill) => ({
        value: skill.id,
        label: skill.name,
        version: skill.current_published_version_id,
      })),
    agent: agents
      .filter(
        (agent) =>
          active(agent) &&
          agent.app_type === "agent" &&
          agent.published &&
          agent.publication_scope !== "private" &&
          agent.current_published_version_id
      )
      .map((agent) => ({
        value: agent.id,
        label: agent.name,
        version: agent.current_published_version_id,
      })),
  }

  return resources.map((source) => {
    const available = targets[source.kind]
    const original = available.find((target) => target.value === source.id)
    // A pinned version can differ from today's version of the same resource.
    if (
      original &&
      source.version_id &&
      source.version_id !== original.version
    ) {
      const pinned = { ...original, version: source.version_id }
      return { source, targets: [pinned, ...available], selected: pinned }
    }
    return { source, targets: available, selected: original }
  })
}

export function resourceMappings(
  choices: ResourceChoice[]
): ApplicationResourceMapping[] {
  return choices.flatMap(({ source, selected }) => {
    if (
      !selected ||
      (selected.value === source.id &&
        (selected.version ?? null) === source.version_id)
    )
      return []
    return [
      {
        kind: source.kind,
        source_id: source.id,
        source_version_id: source.version_id,
        target_id: selected.value,
        target_version_id: selected.version ?? null,
      },
    ]
  })
}

export function ApplicationResourceFields({
  choices,
  onChange,
  t,
  busy,
}: {
  choices: ResourceChoice[]
  onChange: (choices: ResourceChoice[]) => void
  t: TFunction
  busy: boolean
}) {
  if (!choices.length) return null
  return (
    <fieldset className="min-w-0 space-y-4 border-t pt-4">
      <legend className="pr-2 text-sm font-medium">{t("目标资源")}</legend>
      <p className="text-sm text-muted-foreground">
        {t("导入前请核对目标资源和版本。替换资源时将使用目标资源的当前版本。")}
      </p>
      {choices.map(({ source, targets, selected }, index) => {
        const id = `import-resource-${index}`
        const label = [
          t(kindLabels[source.kind]),
          source.label,
          source.id.slice(0, 8),
          source.version_id?.slice(0, 8),
        ]
          .filter(Boolean)
          .join(" · ")
        const options = targets.map((target, position) => {
          const original =
            target.value === source.id && target.version === source.version_id
          const version = target.version
            ? ` · ${t(original ? "保留原版本" : "当前版本")} ${target.version.slice(0, 8)}`
            : ""
          return { value: String(position), label: target.label + version }
        })
        if (!selected)
          options.unshift({
            value: "",
            label: t(
              targets.length
                ? "请选择目标资源"
                : "当前工作空间没有可用的目标资源"
            ),
          })
        return (
          <Field key={id} className="min-w-0">
            <FieldLabel htmlFor={id} className="break-all">
              {label}
            </FieldLabel>
            <FilterDropdown
              id={id}
              ariaLabel={label}
              disabled={busy || !targets.length}
              options={options}
              value={selected ? String(targets.indexOf(selected)) : ""}
              onChange={(value) => {
                if (!value) return
                const updated = [...choices]
                updated[index] = {
                  ...choices[index],
                  selected: targets[Number(value)],
                }
                onChange(updated)
              }}
            />
          </Field>
        )
      })}
    </fieldset>
  )
}
