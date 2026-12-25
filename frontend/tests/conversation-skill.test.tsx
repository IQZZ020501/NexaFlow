/* @jsxImportSource react */
import { describe, expect, mock, test } from "bun:test"
import { ConversationSkillButton } from "@/components/agents/conversation-skill-button"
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
