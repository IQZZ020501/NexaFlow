/* @jsxImportSource react */
import { afterEach, describe, expect, mock, test } from "bun:test"
import { useState } from "react"
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react"

import { AgentConfigFields } from "@/components/agents/agent-config-fields"
import type { AgentFormState } from "@/components/agents/agents-page"
import { useLanguage } from "@/contexts/language-provider"
import type { KnowledgeBase } from "@/lib/api/knowledge"
import type { RegisteredModel } from "@/lib/api/llm"
import type { AgentSkill } from "@/lib/api/agent-skills"
import type { ToolSummary } from "@/lib/api/tools"

import {
  jsonResponse,
  makeSession,
  mockNextImage,
  mockUseSession,
  renderPage,
  resetFetch,
  withFetch,
} from "./helpers/dom"

const WS = "ws-1"

const notifyCalls: Array<{ kind: string; message: string }> = []
mockUseSession(
  makeSession({
    notify: (kind: "success" | "error", message: string) =>
      notifyCalls.push({ kind, message }),
  })
)
const stableRouter = {
  push: () => undefined,
  replace: () => undefined,
  back: () => undefined,
  forward: () => undefined,
  prefetch: () => undefined,
  refresh: () => undefined,
}
mock.module("next/navigation", () => ({
  useParams: () => ({}),
  useRouter: () => stableRouter,
  useSearchParams: () => new URLSearchParams(""),
  usePathname: () => "/",
}))
mockNextImage()

afterEach(() => {
  cleanup()
  resetFetch()
  notifyCalls.length = 0
})

function makeModel(id = "model-1"): RegisteredModel {
  return {
    id,
    workspace_id: WS,
    name: "DeepSeek Chat",
    provider: "deepseek",
    provider_type: "openai",
    model_type: "LLM",
    model_name: "deepseek-chat",
    status: "active",
    credential: {},
    api_base: "",
    has_api_key: true,
    visibility: "workspace",
    can_manage: true,
    api_key_hint: null,
    meta: {},
    created_by_user_id: "u-1",
    created_at: "",
    updated_at: "",
  }
}

function makeSkill(id: string, name: string, overrides: Partial<AgentSkill> = {}): AgentSkill {
  return {
    id,
    workspace_id: WS,
    name,
    slug: id,
    description: `${name} description`,
    status: "active",
    visibility: "workspace",
    current_published_version_id: `ver-${id}`,
    created_by_user_id: "u-1",
    created_at: "",
    updated_at: "",
    can_view: true,
    can_use: true,
    can_manage: true,
    ...overrides,
  } as AgentSkill
}

function makeKb(id: string, name: string): KnowledgeBase {
  return {
    id,
    workspace_id: WS,
    name,
    description: "",
    status: "active",
    embedding_model_id: null,
    reranker_model_id: null,
    created_by_user_id: "u-1",
    created_at: "",
    updated_at: "",
    permission: "edit",
  }
}

function makeForm(overrides: Partial<AgentFormState> = {}): AgentFormState {
  return {
    id: "agent-1",
    appType: "agent",
    name: "Assistant",
    description: "Helps users",
    interactionConfig: {
      prologue: "",
      tts_type: "BROWSER",
      file_upload: false,
      file_upload_setting: { file_upload_type: ["document", "image"] },
      user_input_title: "",
    },
    modelId: "model-1",
    imageModelId: "",
    instructions: "Be helpful.",
    knowledgeBaseIds: [],
    skills: [],
    tools: [],
    status: "active",
    ...overrides,
  }
}

function Harness({
  initial,
  skills = [],
  tools = [],
  knowledgeBases = [makeKb("kb-1", "Docs")],
}: {
  initial: AgentFormState
  skills?: AgentSkill[]
  tools?: ToolSummary[]
  knowledgeBases?: KnowledgeBase[]
}) {
  const { t } = useLanguage()
  const [form, setForm] = useState(initial)
  return (
    <>
      <AgentConfigFields
        form={form}
        setForm={setForm}
        models={[makeModel()]}
        knowledgeBases={knowledgeBases}
        skills={skills}
        tools={tools}
        token="tok"
        workspaceId={WS}
        readOnly={false}
        t={t}
      />
      <output data-testid="skills-out">{JSON.stringify(form.skills ?? [])}</output>
    </>
  )
}

describe("AgentConfigFields skills, error paths, and dialogs", () => {
  test("selects, searches, caps at 4, unselects skills and displays fallback skill IDs", async () => {
    const skills = [
      makeSkill("s1", "Skill Alpha"),
      makeSkill("s2", "Skill Beta", { description: "" }),
      makeSkill("s3", "Skill Gamma"),
      makeSkill("s4", "Skill Delta"),
      makeSkill("s5", "Skill Epsilon"),
      makeSkill("s6", "Unpublished", { current_published_version_id: null }),
    ]

    renderPage(
      <Harness
        initial={makeForm({
          skills: [{ skill_id: "unknown-skill", version_id: "v0" }],
        })}
        skills={skills}
      />
    )

    // Expand skills accordion to view selected skill fallback id
    const skillsToggle = screen.getByText("技能包").closest("button")!
    fireEvent.click(skillsToggle)
    expect(screen.getByText("unknown-skill")).toBeTruthy()

    // Open skill picker dialog
    fireEvent.click(screen.getByLabelText("关联技能包"))
    const dialog = screen.getByRole("dialog", { name: "关联技能包" })
    expect(within(dialog).getByText("Skill Alpha")).toBeTruthy()
    expect(within(dialog).queryByText("Unpublished")).toBeNull()

    // Search filters skills and shows empty state when no match
    const search = within(dialog).getByPlaceholderText("搜索技能包...")
    fireEvent.change(search, { target: { value: "zzzz" } })
    expect(within(dialog).getByText("暂无可用技能包")).toBeTruthy()
    fireEvent.change(search, { target: { value: "" } })

    // Select 3 more skills (total 4, hitting the 4-skill cap)
    fireEvent.click(within(dialog).getByText("Skill Alpha").closest("label")!)
    fireEvent.click(within(dialog).getByText("Skill Beta").closest("label")!)
    fireEvent.click(within(dialog).getByText("Skill Gamma").closest("label")!)

    // 4th available skill (Skill Delta) should now be disabled due to cap=4
    const deltaCheckbox = within(dialog)
      .getByText("Skill Delta")
      .closest("label")!
      .querySelector('input[type="checkbox"]') as HTMLInputElement
    expect(deltaCheckbox.disabled).toBe(true)

    // Deselect Skill Alpha so cap drops back to 3, then close via Escape (onOpenChange false)
    fireEvent.click(within(dialog).getByText("Skill Alpha").closest("label")!)
    expect(deltaCheckbox.disabled).toBe(false)

    // Close via 完成 button
    fireEvent.click(within(dialog).getByRole("button", { name: "完成" }))
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())

    // Reopen and close via Escape to hit onOpenChange(!open) clearing search
    fireEvent.click(screen.getByLabelText("关联技能包"))
    const reopened = screen.getByRole("dialog", { name: "关联技能包" })
    fireEvent.change(within(reopened).getByPlaceholderText("搜索技能包..."), {
      target: { value: "Beta" },
    })
    fireEvent.keyDown(document.body, { key: "Escape" })
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  })

  test("shows empty skills message when expanded with no skills selected", () => {
    renderPage(<Harness initial={makeForm({ skills: [] })} skills={[]} />)
    fireEvent.click(screen.getByText("技能包").closest("button")!)
    expect(screen.getByText("选择的技能包展示在这里")).toBeTruthy()
  })

  test("notifies when generating system instructions fails and closes knowledge picker on Escape", async () => {
    withFetch(() => jsonResponse({ detail: "failed" }, 500))
    renderPage(<Harness initial={makeForm()} />)

    fireEvent.click(screen.getByRole("button", { name: "AI 生成系统提示词" }))
    await waitFor(() =>
      expect(notifyCalls.at(-1)).toEqual({
        kind: "error",
        message: "系统提示词生成失败，请稍后重试",
      })
    )

    // Open knowledge picker and close via Escape to hit onOpenChange(!open)
    fireEvent.click(screen.getByLabelText("关联知识库"))
    const kbDialog = screen.getByRole("dialog")
    fireEvent.change(within(kbDialog).getByPlaceholderText("搜索知识库..."), {
      target: { value: "Docs" },
    })
    fireEvent.keyDown(document.body, { key: "Escape" })
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  })

  test("disabled image tool cannot be toggled on", () => {
    const disabledImageTool: ToolSummary = {
      id: "tool-image",
      workspace_id: WS,
      kind: "builtin",
      function_name: "generate_image",
      display_name: "Generate image",
      description: "",
      current_version_id: null,
      status: "disabled",
      availability: "unavailable",
      source: { id: "builtin", name: "Builtin", kind: "builtin", transport: null },
      created_by_user_id: null,
      permission: "owner",
      can_view: true,
      can_use: false,
      can_manage: true,
    }
    renderPage(<Harness initial={makeForm()} tools={[disabledImageTool]} />)
    const sw = screen.getByRole("switch", { name: "图片生成" }) as HTMLInputElement
    expect(sw.disabled).toBe(true)
    expect(sw.checked).toBe(false)
  })
})
