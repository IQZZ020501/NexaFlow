/* @jsxImportSource react */
import { describe, expect, mock, test } from "bun:test"
import { ConversationSkillButton } from "@/components/agents/conversation-skill-button"
import { AgentArtifactPreviews } from "@/components/agents/artifacts/agent-artifact-previews"
import {
  AgentArtifactPreviewContext,
  useAgentArtifactPreview,
} from "@/components/agents/artifacts/agent-artifact-preview-context"
import { previewArtifactsForEvents } from "@/lib/agent-artifacts"
import {
  fireEvent,
  jsonResponse,
  makeSession,
  renderPage,
  screen,
  waitFor,
  withFetch,
} from "./helpers/dom"

const notify = mock(() => undefined)
const session = makeSession({ notify })
mock.module("@/contexts/session-context", () => ({
  useOptionalSession: () => session,
}))

function click(name: string) {
  fireEvent.click(screen.getByRole("button", { name }))
}

const packageFile = {
  artifact_id: "23291174-58e4-42ad-9656-2ee0aad1328a",
  filename: "reports.zip",
  download_url: "/api/v1/artifacts/expired",
  skill_package: true,
}
const card = {
  tool_name: "bash",
  status: "succeeded",
  output: { artifacts: [packageFile] },
}

function Cards({
  workspaceId,
  requestedBy,
}: {
  workspaceId?: string
  requestedBy?: string
}) {
  const context = useAgentArtifactPreview("conversation")
  return (
    <AgentArtifactPreviewContext value={context}>
      <AgentArtifactPreviews
        events={[card]}
        skillWorkspaceId={workspaceId}
        requestedBy={requestedBy}
      />
    </AgentArtifactPreviewContext>
  )
}

describe("import a delivered Skill", () => {
  test("only offers import for recognized Skill files with a stable identity", () => {
    for (const [fields, allowed] of [
      [{}, true],
      [{ filename: "SKILL.md" }, true],
      [{ filename: "notes.md" }, false],
      [{ skill_package: false }, false],
      [{ skill_package: undefined }, false],
      [{ artifact_id: "invalid" }, false],
    ] as const) {
      const [file] = previewArtifactsForEvents([
        { ...card, output: { artifacts: [{ ...packageFile, ...fields }] } },
      ])
      expect(!!file.skillPackage).toBe(allowed)
    }
    expect(
      previewArtifactsForEvents([{ ...card, tool_name: "run_skill_script" }])[0]
        .skillPackage
    ).toBeUndefined()
    for (const props of [{}, { workspaceId: "ws-1", requestedBy: "u-2" }]) {
      const view = renderPage(<Cards {...props} />)
      expect(screen.queryByRole("button", { name: "导入技能" })).toBeNull()
      view.unmount()
    }
  })

  test("rechecks access, reviews the original files and saves only on explicit confirmation", async () => {
    const requests: string[] = []
    let payload: unknown
    const files = {
      "SKILL.md": btoa("original"),
      "scripts/main.py": btoa("print(42)"),
    }
    withFetch(async (url, options) => {
      requests.push(url)
      if (url.endsWith("/content")) {
        expect(new Headers(options?.headers).get("authorization")).toBe(
          "Bearer test-token"
        )
        expect(options?.credentials).toBe("omit")
        return new Response("original bundle", {
          headers: { "content-type": "application/zip" },
        })
      }
      if (url.endsWith("/imports/inspect")) {
        const file = (options!.body as FormData).get("file") as File
        expect(file.name).toBe("reports.zip")
        expect(await file.text()).toBe("original bundle")
        return jsonResponse({
          name: "Reports",
          description: "Weekly",
          definition: { instructions: "Summarize", files },
        })
      }
      payload = JSON.parse(String(options?.body))
      return jsonResponse({ id: "draft" })
    })
    renderPage(<Cards workspaceId="chat-space" />)
    expect(requests).toHaveLength(0)
    click("导入技能")
    const input = await screen.findByLabelText("技能指令")
    expect(requests).toEqual([
      "/api/v1/artifacts/" + packageFile.artifact_id + "/content",
      "/api/v1/workspaces/chat-space/agent-skills/imports/inspect",
    ])
    expect(screen.getByRole("button", { name: "scripts/main.py" })).toBeTruthy()
    expect(screen.queryByRole("button", { name: "保存并发布" })).toBeNull()
    fireEvent.change(input, { target: { value: "Reviewed" } })
    click("保存草稿")
    await waitFor(() => expect(screen.queryByLabelText("技能指令")).toBeNull())
    expect(payload).toMatchObject({
      definition: { instructions: "Reviewed", files },
    })
    expect(requests.slice(2)).toEqual([
      "/api/v1/workspaces/chat-space/agent-skills",
    ])
  })

  test("does not create a skill when access is lost, inspection fails or review is cancelled", async () => {
    const requests: string[] = []
    withFetch((url) => {
      requests.push(url)
      if (requests.length === 1)
        return jsonResponse({ detail: "unavailable" }, 404)
      if (url.endsWith("/content")) return new Response("bundle")
      if (requests.length === 3)
        return jsonResponse({ detail: "Invalid Skill ZIP archive." }, 422)
      return jsonResponse({
        name: "Reports",
        description: "Weekly",
        definition: { instructions: "Review", files: {} },
      })
    })
    renderPage(<Cards workspaceId="ws-1" requestedBy="u-1" />)
    click("导入技能")
    await waitFor(() =>
      expect(notify).toHaveBeenCalledWith("error", "资源不存在或无权访问")
    )
    click("导入技能")
    await waitFor(() =>
      expect(notify).toHaveBeenCalledWith(
        "error",
        "技能包无效，请检查 ZIP 文件后重试。"
      )
    )
    click("导入技能")
    await screen.findByLabelText("技能指令")
    click("取消")
    expect(requests).toHaveLength(5)
    expect(requests.some((url) => url.endsWith("/agent-skills"))).toBe(false)
  })
})

describe("save a conversation as a skill", () => {
  test("previews a public chat with consent, then saves edited instructions privately in the source workspace", async () => {
    const requests: string[] = []
    let payload: Record<string, unknown> = {}
    withFetch((url, options) => {
      expect(options?.method).toBe("POST")
      requests.push(url)
      if (url.endsWith("/skill-draft")) {
        expect(options?.body).toBeUndefined()
        return jsonResponse({
          workspace_id: "chat-space",
          name: "Summaries",
          description: "For weekly reports",
          instructions: "Summarize meeting decisions.",
        })
      }
      payload = JSON.parse(String(options?.body))
      return jsonResponse({ id: "new-skill" })
    })
    renderPage(<ConversationSkillButton agentId="agent-1" runId="run-1" />)
    click("保存为技能")
    click("取消")
    expect(requests).toEqual([])
    click("保存为技能")
    click("生成技能草稿")
    const instructions = await screen.findByLabelText("技能指令")
    expect((instructions as HTMLTextAreaElement).value).toBe(
      "Summarize meeting decisions."
    )
    expect(screen.queryByText("保存并发布")).toBeNull()
    expect(screen.queryByText("导入技能")).toBeNull()
    expect(requests).toEqual([
      "/api/v1/public/agents/agent-1/runs/run-1/skill-draft",
    ])
    fireEvent.change(instructions, { target: { value: "Include deadlines." } })
    click("保存草稿")
    await waitFor(() => expect(screen.queryByLabelText("技能指令")).toBeNull())
    expect(requests[1]).toBe("/api/v1/workspaces/chat-space/agent-skills")
    expect(requests).toHaveLength(2)
    expect(payload).toMatchObject({
      name: "Summaries",
      definition: {
        instructions: "Include deadlines.",
        tools: [],
        files: {},
        knowledge_base_ids: [],
      },
    })
  })

  test("hides other users' console actions and handles model failures without saving", async () => {
    const props = { agentId: "a", runId: "r", workspaceId: "ws-1" }
    const denied = renderPage(
      <ConversationSkillButton {...props} requestedBy="u-2" />
    )
    expect(screen.queryByRole("button", { name: "保存为技能" })).toBeNull()
    denied.unmount()
    const requests: string[] = []
    withFetch((url) => {
      requests.push(url)
      return jsonResponse({ detail: "Skill draft generation failed." }, 502)
    })
    renderPage(<ConversationSkillButton {...props} requestedBy="u-1" />)
    click("保存为技能")
    click("生成技能草稿")
    await waitFor(() =>
      expect(notify).toHaveBeenCalledWith(
        "error",
        "技能草稿生成失败，请稍后重试。"
      )
    )
    expect(requests).toEqual([
      "/api/v1/workspaces/ws-1/agents/a/runs/r/skill-draft",
    ])
    expect(screen.queryByLabelText("技能指令")).toBeNull()
  })
})
