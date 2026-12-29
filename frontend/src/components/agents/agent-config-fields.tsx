"use client"

import type { AccessToken } from "@/lib/api-client"

import * as React from "react"
import {
  BrainCircuitIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ImagePlusIcon,
  PlusIcon,
  SearchIcon,
  SlidersHorizontalIcon,
  WrenchIcon,
} from "lucide-react"

import { AgentPromptEditor } from "./agent-prompt-editor"
import { AgentAppearanceFields } from "./agent-appearance-fields"
import { AgentGuidanceFields } from "./agent-guidance"
import { AgentAdvancedSettings } from "./agent-advanced-settings"
import { AgentChatIcon } from "./agent-chat-icon"
import { KnowledgeIcon } from "@/components/knowledge/knowledge-icon"
import { ToolPicker } from "@/components/tools/tool-picker"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { ResourceCardIcon } from "@/components/ui/resource-card"
import { useSession } from "@/contexts/session-context"
import { generateAgentInstructions } from "@/lib/api/agents"
import type { KnowledgeBase } from "@/lib/api/knowledge"
import type { ToolSummary } from "@/lib/api/tools"
import type { AgentSkill, AgentSkillRef } from "@/lib/api/agent-skills"
import { integrationName, integrationToolName } from "@/lib/integrations"
import { toolBindingGroups } from "@/lib/tool-groups"
import { isRegularAgentTool } from "@/lib/tool-visibility"

import {
  AgentBasicFields,
  AgentOptionalFields,
  type AgentBasicFieldsProps,
} from "./agent-basic-fields"

type AgentConfigFieldsProps = AgentBasicFieldsProps & {
  knowledgeBases: KnowledgeBase[]
  skills?: AgentSkill[]
  tools: ToolSummary[]
  token: AccessToken
  workspaceId: string
  hasLegacyToolBindings?: boolean
}

/**
 * Renders configuration fields for an agent or workflow, including its identity, model, status, knowledge bases, and tools.
 *
 * @param form - The current agent or workflow configuration.
 * @param setForm - Updates the configuration state.
 * @param models - Available models for selection.
 * @param knowledgeBases - Available knowledge bases.
 * @param tools - Available tools.
 * @param token - Authentication token used by the tool picker.
 * @param workspaceId - Workspace identifier used by the tool picker.
 * @param hasLegacyToolBindings - Whether the agent has legacy tool bindings.
 * @param readOnly - Whether the configuration controls are disabled.
 * @param t - Translates interface text.
 */
export function AgentConfigFields({
  form,
  setForm,
  models,
  knowledgeBases,
  skills = [],
  tools,
  token,
  workspaceId,
  hasLegacyToolBindings = false,
  readOnly,
  t,
}: AgentConfigFieldsProps) {
  const { notify } = useSession()
  const basicFields = { form, setForm, models, readOnly, t }
  const [resourcePicker, setResourcePicker] = React.useState<
    "knowledge" | null
  >(null)
  const [isKnowledgeOpen, setIsKnowledgeOpen] = React.useState(false)
  const [isSkillsOpen, setIsSkillsOpen] = React.useState(false)
  const [isToolsOpen, setIsToolsOpen] = React.useState(false)
  const [isToolPickerOpen, setIsToolPickerOpen] = React.useState(false)
  const [isSkillPickerOpen, setIsSkillPickerOpen] = React.useState(false)
  const [skillSearch, setSkillSearch] = React.useState("")
  const [knowledgeSearch, setKnowledgeSearch] = React.useState("")
  const [isGeneratingInstructions, setIsGeneratingInstructions] =
    React.useState(false)

  const activeKnowledgeBases = knowledgeBases.filter(
    (knowledgeBase) => knowledgeBase.status === "active"
  )
  const filteredKnowledgeBases = React.useMemo(() => {
    const query = knowledgeSearch.trim().toLowerCase()
    if (!query) return activeKnowledgeBases
    return activeKnowledgeBases.filter((knowledgeBase) =>
      `${knowledgeBase.name} ${knowledgeBase.description}`
        .toLowerCase()
        .includes(query)
    )
  }, [activeKnowledgeBases, knowledgeSearch])
  const selectedKnowledgeBaseNames = form.knowledgeBaseIds
    .map((id) => knowledgeBases.find((item) => item.id === id)?.name)
    .filter((name): name is string => Boolean(name))
  const regularToolRefs = form.tools.filter((reference) => {
    const tool = tools.find((item) => item.id === reference.tool_id)
    return !tool || isRegularAgentTool(tool)
  })
  const selectedToolGroups = toolBindingGroups(regularToolRefs, tools, t)
  const integrations = form.integrations ?? []
  const toolCount = selectedToolGroups.length + integrations.length
  const imageTool = tools.find(
    (tool) => tool.function_name === "generate_image"
  )
  const isImageEnabled = Boolean(
    imageTool &&
    form.tools.some((reference) => reference.tool_id === imageTool.id)
  )
  const canEnableImage = Boolean(
    imageTool?.can_use &&
    imageTool.current_version_id &&
    imageTool.status === "active" &&
    imageTool.availability === "available"
  )
  const imageSwitchDisabled = readOnly || (!isImageEnabled && !canEnableImage)
  const selectedSkillNames = (form.skills ?? []).map((reference) => {
    return (
      skills.find((skill) => skill.id === reference.skill_id)?.name ??
      reference.skill_id
    )
  })
  const filteredSkills = skills.filter((skill) => {
    const query = skillSearch.trim().toLowerCase()
    return (
      skill.can_use &&
      skill.status === "active" &&
      skill.current_published_version_id &&
      (!query || `${skill.name} ${skill.description}`.toLowerCase().includes(query))
    )
  })

  function toggleSkill(skill: AgentSkill) {
    const versionId = skill.current_published_version_id
    if (!versionId) return
    setForm((current) => {
      const currentSkills = current.skills ?? []
      const existing = currentSkills.find(
        (item) => item.skill_id === skill.id
      )
      if (existing) {
        return {
          ...current,
          skills: currentSkills.filter((item) => item.skill_id !== skill.id),
        }
      }
      if (currentSkills.length >= 4) return current
      return {
        ...current,
        skills: [
          ...currentSkills,
          {
            skill_id: skill.id,
            version_id: versionId,
          } satisfies AgentSkillRef,
        ],
      }
    })
  }

  function toggleKnowledgeBase(id: string) {
    setForm((current) => {
      const selected = current.knowledgeBaseIds.includes(id)
      return {
        ...current,
        knowledgeBaseIds: selected
          ? current.knowledgeBaseIds.filter((item) => item !== id)
          : [...current.knowledgeBaseIds, id],
      }
    })
  }

  function toggleImageGeneration() {
    if (!imageTool) return
    setForm((current) => {
      if (
        current.tools.some((reference) => reference.tool_id === imageTool.id)
      ) {
        return {
          ...current,
          tools: current.tools.filter(
            (reference) => reference.tool_id !== imageTool.id
          ),
        }
      }
      if (!canEnableImage || !imageTool.current_version_id) {
        return current
      }
      return {
        ...current,
        tools: [
          ...current.tools,
          { tool_id: imageTool.id, version_id: imageTool.current_version_id },
        ],
      }
    })
  }

  async function generateQuickTasks() {
    if (!form.id || !form.modelId) return []
    try {
      const result = await generateAgentInstructions(
        token,
        workspaceId,
        form.id,
        form.modelId,
        JSON.stringify({
          name: form.name,
          description: form.description,
          tools: selectedToolGroups.map((group) => group.name),
          skills: selectedSkillNames,
          instructions: form.instructions,
        }).slice(0, 8000),
        "quick_tasks"
      )
      const parsed: unknown = JSON.parse(
        result.instructions.trim().replace(/^```(?:json)?\s*|\s*```$/gi, "")
      )
      if (Array.isArray(parsed)) {
        const tasks = parsed.flatMap((item) =>
          typeof item?.title === "string" &&
          item.title.trim() &&
          item.title.length <= 32 &&
          typeof item.prompt === "string" &&
          item.prompt.trim() &&
          item.prompt.length <= 2000
            ? [
                {
                  title: item.title.trim() as string,
                  prompt: item.prompt.trim() as string,
                },
              ]
            : []
        )
        if (tasks.length) return tasks.slice(0, 4)
      }
    } catch {
      // A malformed model response is handled like a failed generation.
    }
    notify("error", t("引导问题生成失败，请稍后重试。"))
    return []
  }

  async function handleGenerateInstructions() {
    const content = form.instructions.trim()
    if (!form.id || !form.modelId || !content) return

    setIsGeneratingInstructions(true)
    try {
      const result = await generateAgentInstructions(
        token,
        workspaceId,
        form.id,
        form.modelId,
        content
      )
      setForm((current) => ({
        ...current,
        instructions: result.instructions,
      }))
    } catch {
      notify("error", t("系统提示词生成失败，请稍后重试"))
    } finally {
      setIsGeneratingInstructions(false)
    }
  }

  if (form.appType === "workflow") {
    return (
      <div className="grid gap-4 sm:grid-cols-2">
        <AgentBasicFields {...basicFields} />
        {form.id ? <AgentStatusField {...basicFields} /> : null}
        <AgentOptionalFields {...basicFields} />
      </div>
    )
  }

  return (
    <>
      <FieldGroup className="gap-3">
        <section className="rounded-xl border bg-background p-4 shadow-xs">
          <div className="mb-4 flex items-center gap-3">
            <ResourceCardIcon tone="violet">
              <AgentChatIcon className="size-4" />
            </ResourceCardIcon>
            <div>
              <h3 className="text-sm font-semibold">{t("基本信息")}</h3>
              <p className="text-xs text-muted-foreground">
                {t(
                  !form.id
                    ? "填写应用名称、描述和模型。"
                    : "配置 Agent 使用的模型、知识库和工具。"
                )}
              </p>
            </div>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <AgentBasicFields {...basicFields} />
            <AgentOptionalFields {...basicFields} />
          </div>
        </section>

        {form.id && form.appType === "agent" ? (
          <AgentPromptEditor
            key={form.id}
            {...basicFields}
            generating={isGeneratingInstructions}
            onGenerate={handleGenerateInstructions}
          />
        ) : null}

        {form.id ? (
          <h3 className="text-sm font-semibold">{t("能力配置")}</h3>
        ) : null}
        {form.id && form.appType === "agent" ? (
          <section className="rounded-xl border bg-background shadow-xs">
            <div className="flex items-center gap-2 px-4 py-3">
              <button
                type="button"
                className="flex min-w-0 flex-1 items-center gap-3 rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
                aria-expanded={isSkillsOpen}
                onClick={() => setIsSkillsOpen((current) => !current)}
              >
                <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-violet-500/10 text-violet-700 dark:text-violet-400">
                  <BrainCircuitIcon className="size-4" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-medium">
                    {t("技能包")}
                  </span>
                  <span className="block text-xs text-muted-foreground">
                    {t("{value} 个技能包", { value: (form.skills ?? []).length })}
                  </span>
                </span>
                <ChevronRightIcon
                  className={`size-4 text-muted-foreground transition-transform ${isSkillsOpen ? "rotate-90" : ""}`}
                />
              </button>
              <Button
                type="button"
                variant="outline"
                size="icon-sm"
                aria-label={t("关联技能包")}
                title={t("关联技能包")}
                disabled={readOnly}
                onClick={() => {
                  setSkillSearch("")
                  setIsSkillPickerOpen(true)
                }}
              >
                <PlusIcon />
              </Button>
            </div>
            {isSkillsOpen ? (
              <div className="border-t px-4 py-3">
                {selectedSkillNames.length > 0 ? (
                  <div className="flex flex-wrap gap-1.5">
                    {selectedSkillNames.map((name, index) => (
                      <Badge
                        key={`${form.skills?.[index]?.skill_id}:${form.skills?.[index]?.version_id}`}
                        variant="secondary"
                        className="font-normal"
                      >
                        {name}
                      </Badge>
                    ))}
                  </div>
                ) : (
                  <p className="text-sm text-muted-foreground">
                    {t("选择的技能包展示在这里")}
                  </p>
                )}
              </div>
            ) : null}
          </section>
        ) : null}

        {form.id && form.appType === "agent" ? (
          <section className="rounded-xl border bg-background shadow-xs">
            <div className="flex items-center gap-2 px-4 py-3">
              <button
                type="button"
                className="flex min-w-0 flex-1 items-center gap-3 rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
                aria-expanded={isKnowledgeOpen}
                onClick={() => setIsKnowledgeOpen((current) => !current)}
              >
                <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-emerald-500/10 text-emerald-700 dark:text-emerald-400">
                  <KnowledgeIcon className="size-4" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-medium">
                    {t("关联知识库")}
                  </span>
                  <span className="block text-xs text-muted-foreground">
                    {t("{value} 个知识库", {
                      value: form.knowledgeBaseIds.length,
                    })}
                  </span>
                </span>
                <ChevronRightIcon
                  className={`size-4 text-muted-foreground transition-transform ${isKnowledgeOpen ? "rotate-90" : ""}`}
                />
              </button>
              <Button
                type="button"
                variant="outline"
                size="icon-sm"
                aria-label={t("关联知识库")}
                title={t("关联知识库")}
                disabled={readOnly}
                onClick={() => {
                  setKnowledgeSearch("")
                  setResourcePicker("knowledge")
                }}
              >
                <PlusIcon />
              </Button>
            </div>
            {isKnowledgeOpen ? (
              <div className="grid gap-3 border-t px-4 py-3">
                {selectedKnowledgeBaseNames.length > 0 ? (
                  <div className="flex flex-wrap gap-1.5">
                    {selectedKnowledgeBaseNames.map((name) => (
                      <Badge
                        key={name}
                        variant="secondary"
                        className="font-normal"
                      >
                        {name}
                      </Badge>
                    ))}
                  </div>
                ) : (
                  <p className="text-sm text-muted-foreground">
                    {t("关联的知识库展示在这里")}
                  </p>
                )}
              </div>
            ) : null}
          </section>
        ) : null}

        {form.id && form.appType === "agent" ? (
          <section className="rounded-xl border bg-background shadow-xs">
            <div className="flex items-center gap-2 px-4 py-3">
              <button
                type="button"
                className="flex min-w-0 flex-1 items-center gap-3 rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
                aria-expanded={isToolsOpen}
                onClick={() => setIsToolsOpen((current) => !current)}
              >
                <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-sky-500/10 text-sky-700 dark:text-sky-400">
                  <WrenchIcon className="size-4" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-medium">{t("工具")}</span>
                  <span className="block text-xs text-muted-foreground">
                    {t("{value} 个工具", { value: toolCount })}
                  </span>
                </span>
                <ChevronRightIcon
                  className={`size-4 text-muted-foreground transition-transform ${isToolsOpen ? "rotate-90" : ""}`}
                />
              </button>
              <Button
                type="button"
                variant="outline"
                size="icon-sm"
                aria-label={t("工具")}
                title={t("工具")}
                disabled={readOnly}
                onClick={() => setIsToolPickerOpen(true)}
              >
                <PlusIcon />
              </Button>
            </div>
            {isToolsOpen ? (
              <div className="border-t px-4 py-3">
                {hasLegacyToolBindings && regularToolRefs.length === 0 ? (
                  <p className="mb-3 rounded-lg border border-amber-500/30 bg-amber-500/10 p-2.5 text-xs leading-5 text-amber-800 dark:text-amber-300">
                    {t(
                      "此 Agent 仍绑定旧版 MCP 工具；旧绑定不会继续写入，请重新选择需要保留的工具。"
                    )}
                  </p>
                ) : null}
                {selectedToolGroups.length > 0 ? (
                  <div className="flex flex-wrap gap-1.5">
                    {selectedToolGroups.map((group) => (
                      <Badge
                        key={group.id}
                        variant="secondary"
                        className="font-normal"
                      >
                        {group.name}
                      </Badge>
                    ))}
                  </div>
                ) : null}
                {integrations.map(({ provider, operations }) => (
                  <details key={provider} className="py-1 text-xs">
                    <summary className="cursor-pointer py-1 font-medium">
                      {t(integrationName(provider))} · {t("已选择 {count} 项", {
                        count: operations.length,
                      })}
                      <span className="ml-2 font-normal text-muted-foreground">
                        {t("使用当前用户的账号")}
                      </span>
                    </summary>
                    <div className="flex flex-wrap gap-1.5 py-1">
                      {operations.map((operation) => (
                        <Badge key={operation} variant="secondary" className="font-normal">
                          {integrationToolName(`${provider}_${operation}`, t) ?? operation}
                        </Badge>
                      ))}
                    </div>
                  </details>
                ))}
                {!toolCount ? (
                  <p className="text-sm text-muted-foreground">
                    {t("选择的工具展示在这里")}
                  </p>
                ) : null}
              </div>
            ) : null}
          </section>
        ) : null}

        {form.id && form.appType === "agent" ? (
          <section className="rounded-xl border bg-background shadow-xs">
            <div className="flex items-center gap-3 px-4 py-3">
              <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-amber-500/10 text-amber-700 dark:text-amber-400">
                <ImagePlusIcon className="size-4" />
              </span>
              <div className="min-w-0 flex-1">
                <h3 className="text-sm font-medium">{t("图片生成")}</h3>
              </div>
              <label
                className={`relative inline-flex shrink-0 items-center ${imageSwitchDisabled ? "cursor-not-allowed" : "cursor-pointer"}`}
                title={
                  !isImageEnabled && !canEnableImage
                    ? t("暂无可用的图片生成工具")
                    : undefined
                }
              >
                <input
                  type="checkbox"
                  role="switch"
                  aria-label={t("图片生成")}
                  checked={isImageEnabled}
                  disabled={imageSwitchDisabled}
                  onChange={toggleImageGeneration}
                  className="peer sr-only"
                />
                <span
                  aria-hidden="true"
                  className="h-6 w-10 rounded-full border border-input bg-input transition-colors peer-checked:border-primary peer-checked:bg-primary peer-focus-visible:ring-2 peer-focus-visible:ring-ring peer-focus-visible:ring-offset-2 peer-disabled:opacity-50"
                />
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute top-0.5 left-0.5 size-5 rounded-full bg-background shadow-xs transition-transform peer-checked:translate-x-4 peer-disabled:opacity-50"
                />
              </label>
            </div>
          </section>
        ) : null}

        {form.id ? (
          <>
            <h3 className="text-sm font-semibold">{t("交互配置")}</h3>
            <AgentGuidanceFields
              models={models}
              key={form.id}
              value={form.interactionConfig}
              disabled={readOnly}
              onChange={(interactionConfig) =>
                setForm((current) => ({ ...current, interactionConfig }))
              }
              onGenerate={form.modelId ? generateQuickTasks : undefined}
            />
            <AgentAppearanceFields
              {...basicFields}
              token={token}
              workspaceId={workspaceId}
            />
            <AgentAdvancedSettings {...basicFields} />
          </>
        ) : null}
        {form.id ? (
          <section className="rounded-xl border bg-background p-4 shadow-xs">
            <AgentStatusField {...basicFields} />
          </section>
        ) : null}
      </FieldGroup>

      <Dialog
        open={form.appType === "agent" && resourcePicker === "knowledge"}
        onOpenChange={(open) => {
          setResourcePicker(open ? "knowledge" : null)
          if (!open) setKnowledgeSearch("")
        }}
      >
        <DialogContent className="max-h-[calc(100svh-2rem)] max-w-xl gap-0 overflow-hidden p-0">
          <DialogHeader className="border-b bg-muted/25 px-5 py-5 sm:px-6">
            <div className="flex items-start gap-3">
              <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-emerald-500/10 text-emerald-700 dark:text-emerald-400">
                <KnowledgeIcon className="size-5" />
              </span>
              <div className="min-w-0 pt-0.5">
                <DialogTitle>{t("关联知识库")}</DialogTitle>
                <DialogDescription className="mt-1.5 leading-5">
                  {t("按需选择要关联的知识库。")}
                </DialogDescription>
              </div>
            </div>
          </DialogHeader>
          <div className="border-b px-3 py-3 sm:px-4">
            <div className="relative">
              <SearchIcon className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={knowledgeSearch}
                onChange={(event) => setKnowledgeSearch(event.target.value)}
                className="bg-muted/20 pl-9"
                aria-label={t("搜索{label}...", { label: t("知识库") })}
                placeholder={t("搜索{label}...", { label: t("知识库") })}
                autoFocus
              />
            </div>
          </div>
          <div className="max-h-[46svh] min-h-48 overflow-y-auto p-3 sm:p-4">
            {activeKnowledgeBases.length === 0 ? (
              <div className="flex min-h-40 flex-col items-center justify-center gap-3 rounded-xl border border-dashed bg-muted/20 p-6 text-center">
                <span className="flex size-10 items-center justify-center rounded-xl bg-muted">
                  <KnowledgeIcon className="size-4 text-muted-foreground" />
                </span>
                <p className="text-sm text-muted-foreground">
                  {t("暂无可用知识库")}
                </p>
              </div>
            ) : filteredKnowledgeBases.length === 0 ? (
              <div className="flex min-h-40 items-center justify-center rounded-xl border border-dashed bg-muted/20 p-6 text-center">
                <p className="text-sm text-muted-foreground">
                  {t("没有匹配的知识库")}
                </p>
              </div>
            ) : (
              <fieldset className="space-y-2" disabled={readOnly}>
                {filteredKnowledgeBases.map((knowledgeBase) => {
                  const checked = form.knowledgeBaseIds.includes(
                    knowledgeBase.id
                  )
                  return (
                    <label
                      key={knowledgeBase.id}
                      className={`group flex items-center gap-3 rounded-xl border p-3.5 transition-[border-color,background-color,box-shadow] ${
                        checked
                          ? "border-foreground/20 bg-muted/70 shadow-xs"
                          : "border-border/70 hover:border-foreground/20 hover:bg-muted/35"
                      } cursor-pointer`}
                    >
                      <input
                        type="checkbox"
                        className="sr-only"
                        checked={checked}
                        onChange={() => toggleKnowledgeBase(knowledgeBase.id)}
                      />
                      <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-emerald-500/10 text-emerald-700 dark:text-emerald-400">
                        <KnowledgeIcon className="size-4" />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium">
                          {knowledgeBase.name}
                        </span>
                        {knowledgeBase.description ? (
                          <span className="mt-0.5 line-clamp-2 block text-xs leading-5 text-muted-foreground">
                            {knowledgeBase.description}
                          </span>
                        ) : null}
                      </span>
                      <span
                        className={`flex size-6 shrink-0 items-center justify-center rounded-full border transition-colors ${
                          checked
                            ? "border-foreground bg-foreground text-background"
                            : "border-muted-foreground/30 text-transparent group-hover:border-muted-foreground/60"
                        }`}
                        aria-hidden="true"
                      >
                        <CheckIcon className="size-3.5" />
                      </span>
                    </label>
                  )
                })}
              </fieldset>
            )}
          </div>
          <DialogFooter className="flex-col border-t bg-muted/20 px-5 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-6">
            <p className="text-xs text-muted-foreground">
              {t("{value} 个知识库", {
                value: form.knowledgeBaseIds.length,
              })}
            </p>
            <Button
              type="button"
              className="w-full sm:w-auto sm:min-w-20"
              onClick={() => setResourcePicker(null)}
            >
              {t("完成")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={form.appType === "agent" && isSkillPickerOpen}
        onOpenChange={(open) => {
          setIsSkillPickerOpen(open)
          if (!open) setSkillSearch("")
        }}
      >
        <DialogContent className="max-h-[calc(100svh-2rem)] max-w-xl gap-0 overflow-hidden p-0">
          <DialogHeader className="border-b bg-muted/25 px-5 py-5 sm:px-6">
            <div className="flex items-start gap-3">
              <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-violet-500/10 text-violet-700 dark:text-violet-400">
                <BrainCircuitIcon className="size-5" />
              </span>
              <div className="min-w-0 pt-0.5">
                <DialogTitle>{t("关联技能包")}</DialogTitle>
                <DialogDescription className="mt-1.5 leading-5">
                  {t("选择已发布且有使用权限的技能包，最多 {value} 个。", {
                    value: 4,
                  })}
                </DialogDescription>
              </div>
            </div>
          </DialogHeader>
          <div className="border-b px-3 py-3 sm:px-4">
            <div className="relative">
              <SearchIcon className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={skillSearch}
                onChange={(event) => setSkillSearch(event.target.value)}
                className="bg-muted/20 pl-9"
                aria-label={t("搜索{label}...", { label: t("技能包") })}
                placeholder={t("搜索{label}...", { label: t("技能包") })}
                autoFocus
              />
            </div>
          </div>
          <div className="max-h-[46svh] min-h-48 overflow-y-auto p-3 sm:p-4">
            {filteredSkills.length === 0 ? (
              <div className="flex min-h-40 items-center justify-center rounded-xl border border-dashed bg-muted/20 p-6 text-center">
                <p className="text-sm text-muted-foreground">
                  {t("暂无可用技能包")}
                </p>
              </div>
            ) : (
              <fieldset className="space-y-2" disabled={readOnly}>
                {filteredSkills.map((skill) => {
                  const selected = (form.skills ?? []).some(
                    (item) => item.skill_id === skill.id
                  )
                  const disabled = !selected && (form.skills ?? []).length >= 4
                  return (
                    <label
                      key={skill.id}
                      className={`group flex items-center gap-3 rounded-xl border p-3.5 transition-[border-color,background-color,box-shadow] ${
                        selected
                          ? "border-foreground/20 bg-muted/70 shadow-xs"
                          : "border-border/70 hover:border-foreground/20 hover:bg-muted/35"
                      } ${disabled ? "cursor-not-allowed opacity-50" : "cursor-pointer"}`}
                    >
                      <input
                        type="checkbox"
                        className="sr-only"
                        checked={selected}
                        disabled={disabled}
                        onChange={() => toggleSkill(skill)}
                      />
                      <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-violet-500/10 text-violet-700 dark:text-violet-400">
                        <BrainCircuitIcon className="size-4" />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium">
                          {skill.name}
                        </span>
                        {skill.description ? (
                          <span className="mt-0.5 line-clamp-2 block text-xs leading-5 text-muted-foreground">
                            {skill.description}
                          </span>
                        ) : null}
                      </span>
                      <span
                        className={`flex size-6 shrink-0 items-center justify-center rounded-full border transition-colors ${
                          selected
                            ? "border-foreground bg-foreground text-background"
                            : "border-muted-foreground/30 text-transparent group-hover:border-muted-foreground/60"
                        }`}
                        aria-hidden="true"
                      >
                        <CheckIcon className="size-3.5" />
                      </span>
                    </label>
                  )
                })}
              </fieldset>
            )}
          </div>
          <DialogFooter className="flex-col border-t bg-muted/20 px-5 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-6">
            <p className="text-xs text-muted-foreground">
              {t("{value} 个技能包", { value: (form.skills ?? []).length })}
            </p>
            <Button
              type="button"
              className="w-full sm:w-auto sm:min-w-20"
              onClick={() => setIsSkillPickerOpen(false)}
            >
              {t("完成")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {isToolPickerOpen ? (
        <ToolPicker
          open={form.appType === "agent"}
          onOpenChange={setIsToolPickerOpen}
          token={token}
          workspaceId={workspaceId}
          value={form.tools}
          integrations={integrations}
          onIntegrationsChange={(next) =>
            setForm((current) => ({ ...current, integrations: next }))
          }
          onChange={(nextTools) =>
            setForm((current) => ({
              ...current,
              tools: nextTools,
            }))
          }
        />
      ) : null}
    </>
  )
}

function AgentStatusField({
  form,
  setForm,
  readOnly,
  t,
}: Pick<AgentBasicFieldsProps, "form" | "setForm" | "readOnly" | "t">) {
  return (
    <Field>
      <div className="flex items-center gap-2">
        {form.appType === "agent" ? (
          <span className="flex size-8 items-center justify-center rounded-lg bg-muted">
            <SlidersHorizontalIcon className="size-4 text-muted-foreground" />
          </span>
        ) : null}
        <FieldLabel htmlFor="agent-status">{t("状态")}</FieldLabel>
      </div>
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <Button
            id="agent-status"
            type="button"
            variant="outline"
            className="h-9 w-full justify-between px-3 font-normal"
            disabled={readOnly}
          >
            <span>{t(form.status === "active" ? "已启用" : "已停用")}</span>
            <ChevronDownIcon data-icon="inline-end" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="start"
          className="w-(--radix-dropdown-menu-trigger-width)"
        >
          <DropdownMenuGroup>
            {(["active", "disabled"] as const).map((status) => (
              <DropdownMenuItem
                key={status}
                className="justify-between"
                onSelect={() => setForm((current) => ({ ...current, status }))}
              >
                <span>{t(status === "active" ? "已启用" : "已停用")}</span>
                {form.status === status ? (
                  <CheckIcon className="text-primary" />
                ) : null}
              </DropdownMenuItem>
            ))}
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </Field>
  )
}
