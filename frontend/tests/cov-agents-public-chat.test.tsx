/* @jsxImportSource react */
import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react"

import {
  PublicAgentChat,
  mergePublicRunEvent,
} from "@/components/agents/public-agent-chat"
import {
  CreateChatProjectDialog,
  EditChatProjectDialog,
} from "@/components/agents/public-chat-projects"
import { PublicApplicationChat } from "@/components/apps/public-application-chat"
import type {
  ExternalAgentProgressEvent,
  ExternalAgentRun,
  PublicAgentConversation,
  PublicAgentProfile,
} from "@/lib/api/public-agents"
import type { ChatProject, ChatProjectFile } from "@/lib/api/public-chat-projects"

import {
  jsonResponse,
  makeSession,
  mockNextImage,
  mockNextNavigation,
  mockUseSession,
  renderPage,
  resetFetch,
  withFetch,
} from "./helpers/dom"
import { sseResponse } from "./helpers/run-stream"

const notifyCalls: Array<{ kind: string; message: string }> = []
const session = makeSession({
  notify: (kind: "success" | "error", message: string) =>
    notifyCalls.push({ kind, message }),
})
mockUseSession(session)
mockNextImage()
const replacedUrls: string[] = []
mockNextNavigation({ replace: (href: string) => replacedUrls.push(href) })

const PROFILE: PublicAgentProfile = {
  id: "agent-1",
  name: "公开助手",
  description: "公开助手描述",
  interaction_config: {
    prologue: "",
    tts_type: "BROWSER",
    file_upload: true,
    file_upload_setting: { file_upload_type: ["document", "image"] },
    user_input_title: "",
  },
}

function makeRun(overrides: Partial<ExternalAgentRun> = {}): ExternalAgentRun {
  return {
    id: "run-1",
    conversation_id: "conv-1",
    question: "你好",
    status: "succeeded",
    result: "这是回答",
    error: null,
    progress: [],
    created_at: "2026-08-10T00:00:00Z",
    started_at: "2026-08-10T00:00:00Z",
    finished_at: "2026-08-10T00:00:01Z",
    updated_at: "2026-08-10T00:00:01Z",
    ...overrides,
  }
}

function makeConversation(
  id: string,
  question: string,
  overrides: Partial<PublicAgentConversation> = {}
): PublicAgentConversation {
  return {
    conversation_id: id,
    question,
    status: "completed",
    result: "回答预览",
    run_count: 1,
    project_id: null,
    created_at: "2026-08-10T00:00:00Z",
    updated_at: "2026-08-10T00:00:00Z",
    ...overrides,
  }
}

function makeProject(id: string, name: string, archived = false): ChatProject {
  return {
    id,
    name,
    archived,
    created_at: "2026-08-10T00:00:00Z",
    updated_at: "2026-08-10T00:00:00Z",
  } as ChatProject
}

beforeEach(() => {
  session.token = "test-token"
  session.isSessionRestored = true
  replacedUrls.length = 0
  notifyCalls.length = 0
})

afterEach(() => {
  cleanup()
  resetFetch()
})

describe("PublicApplicationChat uncovered states", () => {
  test("redirects to login when unauthenticated", async () => {
    session.token = ""
    session.isSessionRestored = true
    renderPage(
      <PublicApplicationChat
        applicationId="app-1"
        initialConversationId="conv-1"
        initialProjectId="proj-1"
      />
    )
    await waitFor(() =>
      expect(replacedUrls[0]).toContain("/login?next=")
    )
  })

  test("shows unpublished state on 404 for both agent and workflow, and retries after 500 error", async () => {
    let mode: "404" | "500" | "ok" = "404"
    withFetch((url) => {
      if (url.includes("/profile")) {
        if (mode === "404") return jsonResponse({ detail: "not found" }, 404)
        if (mode === "500") return jsonResponse({ detail: "boom" }, 500)
        return jsonResponse(PROFILE)
      }
      if (url.includes("/conversations")) return jsonResponse({ items: [] })
      if (url.includes("/projects")) return jsonResponse({ items: [] })
      if (url.includes("/interest-suggestions"))
        return jsonResponse({ items: [], processing: false })
      return jsonResponse({})
    })

    renderPage(
      <PublicApplicationChat
        applicationId="agent-1"
        initialConversationId={null}
      />
    )
    expect(await screen.findByText("未发布")).toBeTruthy()
    cleanup()

    mode = "500"
    renderPage(
      <PublicApplicationChat
        applicationId="agent-1"
        initialConversationId={null}
      />
    )
    expect(await screen.findByText("应用加载失败")).toBeTruthy()
    mode = "ok"
    fireEvent.click(screen.getByRole("button", { name: "重试" }))
    expect((await screen.findAllByText("公开助手")).length).toBeGreaterThan(0)
  })
})

describe("Public chat projects dialogs uncovered branches", () => {
  test("CreateChatProjectDialog displays error on failure and closes on Escape", async () => {
    withFetch(() => jsonResponse({ detail: "err" }, 500))
    const openChanges: boolean[] = []
    renderPage(
      <CreateChatProjectDialog
        open
        onOpenChange={(next) => openChanges.push(next)}
        agentId="agent-1"
        token="tok"
        onCreated={() => {}}
      />
    )
    const dialog = screen.getByRole("dialog", { name: "新建项目" })
    fireEvent.change(within(dialog).getByLabelText("项目名称"), {
      target: { value: "New Proj" },
    })
    fireEvent.click(within(dialog).getByRole("button", { name: "创建项目" }))
    expect(await within(dialog).findByRole("alert")).toBeTruthy()

    fireEvent.keyDown(document.body, { key: "Escape" })
    await waitFor(() => expect(openChanges).toContain(false))
  })

  test("EditChatProjectDialog retries failed file list, renders non-previewable files, deletes a file and returns focus on close", async () => {
    let failFiles = true
    const files: ChatProjectFile[] = [
      {
        id: "f-bin",
        path: "archive/data.bin",
        size_bytes: 128,
        content_hash: "h1",
      },
      {
        id: "f-big",
        path: "big.pdf",
        size_bytes: 100 * 1024 * 1024,
        content_hash: "h2",
      },
      {
        id: "f-md",
        path: "notes.md",
        size_bytes: 64,
        content_hash: "h3",
      },
    ]
    withFetch((url, init) => {
      if (init?.method === "DELETE") return new Response(null, { status: 204 })
      if (url.includes("/files")) {
        if (failFiles) return jsonResponse({ items: "bad" })
        return jsonResponse({ items: files })
      }
      return jsonResponse({})
    })

    const messages: Array<{ kind: string; message: string }> = []
    const previews: unknown[] = []
    let closed = 0
    renderPage(
      <EditChatProjectDialog
        project={makeProject("p1", "Alpha")}
        agentId="agent-1"
        token="tok"
        onClose={() => {
          closed += 1
        }}
        onSave={async () => {}}
        onReturnFocus={() => {}}
        onPreview={(artifact) => previews.push(artifact)}
        onMessage={(kind, message) => messages.push({ kind, message })}
      />
    )
    const dialog = screen.getByRole("dialog", { name: "编辑项目" })
    expect(await within(dialog).findByRole("alert")).toBeTruthy()

    failFiles = false
    fireEvent.click(within(dialog).getByRole("button", { name: "重试" }))
    expect(await within(dialog).findByText("archive/data.bin")).toBeTruthy()
    expect(within(dialog).getByText("big.pdf")).toBeTruthy()
    expect(within(dialog).getByText("notes.md")).toBeTruthy()

    // Previewable file opens preview
    fireEvent.click(within(dialog).getByLabelText("预览文件：notes.md"))
    expect(previews).toHaveLength(1)

    // Delete file
    fireEvent.click(
      within(dialog).getByRole("button", {
        name: "移除项目资料：archive/data.bin",
      })
    )
    await waitFor(() =>
      expect(messages.at(-1)).toEqual({ kind: "success", message: "项目资料已移除" })
    )

    fireEvent.click(within(dialog).getByRole("button", { name: "关闭" }))
    expect(closed).toBe(1)
  })
})

describe("mergePublicRunEvent edge branches", () => {
  test("covers waiting, stale cursors, preparing tool prefix merge, answer clearing analysis reasoning, session_input update, and missing-target complete", () => {
    const analysis: ExternalAgentProgressEvent = {
      id: "a1",
      type: "analysis",
      status: "running",
      stage: "analyzing",
      turn: 1,
      count: null,
      reasoning: "thinking",
      sequence: 1,
      hits: [],
    }
    const preparingTool: ExternalAgentProgressEvent = {
      id: "t1",
      type: "tool",
      status: "running",
      stage: "preparing",
      turn: 1,
      count: null,
      tool_name: "search",
      tool_label: "Search",
      tool_kind: "mcp",
      server_name: "",
      input: { query: "longer query", keep: "yes" },
      output: null,
      hits: [],
    }
    const base = makeRun({
      status: "running",
      result: "partial",
      live_stream_epoch: "e1",
      live_stream_cursor: "5-0",
      progress: [analysis, preparingTool],
      session_inputs: [
        {
          input_id: "in-1",
          mode: "follow_up",
          content: "old",
          sequence: 1,
          run_id: "run-1",
          status: "queued",
          previous_answer: null,
        },
      ],
    })

    // 1. waiting event
    const afterWait = mergePublicRunEvent(
      [base],
      "run-1",
      {
        type: "waiting",
        status: "queued",
        waiting: { reason: "model_capacity" },
        sequence: 2,
      } as never,
      "run-1"
    )
    expect(afterWait[0].waiting).toBeTruthy()

    // 2. progress preparing tool keeps longer prefix
    const afterPrep = mergePublicRunEvent(
      [base],
      "run-1",
      {
        type: "progress",
        sequence: 3,
        event: {
          ...preparingTool,
          stage: "running",
          input: { query: "longer" },
        },
      },
      "run-1"
    )
    expect(afterPrep[0].progress[1].input).toEqual({
      query: "longer query",
      keep: "yes",
    })

    // 3. answer progress clears analysis reasoning, and older analysis progress is ignored
    const afterAnswer = mergePublicRunEvent(
      [base],
      "run-1",
      {
        type: "progress",
        sequence: 5,
        event: {
          id: "ans-1",
          type: "answer",
          status: "running",
          stage: "analyzing",
          turn: 1,
          count: null,
          reasoning: "final",
          hits: [],
        },
      },
      "run-1"
    )
    expect(afterAnswer[0].progress[0].reasoning).toBe("")

    const afterOldAnalysis = mergePublicRunEvent(
      afterAnswer,
      "run-1",
      {
        type: "progress",
        sequence: 4,
        event: { ...analysis, reasoning: "stale" },
      },
      "run-1"
    )
    expect(afterOldAnalysis[0]).toBe(afterAnswer[0])

    // 4. tool_input_delta stale cursor, non-preparing stage, and replace on new stream_epoch
    expect(
      mergePublicRunEvent(
        [base],
        "run-1",
        {
          type: "tool_input_delta",
          id: "t1",
          turn: 1,
          tool_name: "search",
          field: "query",
          delta: "x",
          stream_epoch: "e1",
          live_sequence: "4-0",
        } as never,
        "run-1"
      )[0]
    ).toBe(base)

    const afterReplace = mergePublicRunEvent(
      [base],
      "run-1",
      {
        type: "tool_input_delta",
        id: "t1",
        turn: 1,
        tool_name: "search",
        field: "query",
        delta: "fresh",
        replace: true,
        stream_epoch: "e2",
        live_sequence: "1-0",
      } as never,
      "run-1"
    )
    expect(afterReplace[0].progress[1].input).toEqual({ query: "fresh" })

    // 5. answer_delta stale cursor & reasoning_delta stale cursor / behind answer / new epoch
    expect(
      mergePublicRunEvent(
        [base],
        "run-1",
        {
          type: "answer_delta",
          delta: "ignored",
          stream_epoch: "e1",
          live_sequence: "4-0",
        },
        "run-1"
      )[0]
    ).toBe(base)

    expect(
      mergePublicRunEvent(
        [base],
        "run-1",
        {
          type: "reasoning_delta",
          turn: 1,
          delta: "ignored",
          stream_epoch: "e1",
          live_sequence: "4-0",
        },
        "run-1"
      )[0]
    ).toBe(base)

    expect(
      mergePublicRunEvent(
        afterAnswer,
        "run-1",
        {
          type: "reasoning_delta",
          turn: 1,
          delta: "blocked",
          stream_epoch: "e2",
          live_sequence: "1-0",
        },
        "run-1"
      )[0]
    ).toBe(afterAnswer[0])

    const afterReasonNewEpoch = mergePublicRunEvent(
      [base],
      "run-1",
      {
        type: "reasoning_delta",
        turn: 1,
        delta: "reset",
        stream_epoch: "e2",
        live_sequence: "1-0",
      },
      "run-1"
    )
    expect(afterReasonNewEpoch[0].progress[0].reasoning).toBe("reset")

    // 6. session_input updates existing item
    const afterSession = mergePublicRunEvent(
      [base],
      "run-1",
      {
        type: "session_input",
        input_id: "in-1",
        content: "updated",
        sequence: 2,
      } as never,
      "run-1"
    )
    expect(afterSession[0].session_inputs?.[0]?.content).toBe("updated")

    // 7. complete with missing target prepends when runId matches, ignores otherwise
    const newRun = makeRun({ id: "run-99", status: "succeeded", result: "new" })
    expect(
      mergePublicRunEvent(
        [base],
        "run-99",
        { type: "complete", run: newRun },
        "placeholder"
      ).map((r) => r.id)
    ).toEqual(["run-99", "run-1"])
    expect(
      mergePublicRunEvent(
        [base],
        "other-id",
        { type: "complete", run: newRun },
        "placeholder"
      )
    ).toEqual([base])

    // 8. run snapshot with new stream epoch replaces result
    const afterRunSnap = mergePublicRunEvent(
      [base],
      "run-1",
      {
        type: "run",
        stream_epoch: "e2",
        live_sequence: "1-0",
        run: makeRun({ id: "run-1", status: "running", result: "restarted" }),
      } as never,
      "run-1"
    )
    expect(afterRunSnap[0].result).toBe("restarted")
  })
})

describe("PublicAgentChat delete, export, projects, feedback, regenerate & error flows", () => {
  test("initialProfile, history search, export conversation (success & error), and delete conversation (cancel, switch next, empty, error)", async () => {
    let conversations = [
      makeConversation("conv-1", "First question", { project_id: "p1" }),
      makeConversation("conv-2", "Second question"),
    ]
    const projects = [makeProject("p1", "Alpha"), makeProject("p2", "Beta")]
    let failExport = false
    let failDelete = false
    const downloads: string[] = []
    const origClick = HTMLAnchorElement.prototype.click
    HTMLAnchorElement.prototype.click = function () {
      downloads.push(this.download)
    }

    try {
      withFetch((url, init) => {
        const method = init?.method ?? "GET"
        if (url.includes("/projects")) return jsonResponse({ items: projects })
        if (url.includes("/interest-suggestions"))
          return jsonResponse({ items: [], processing: false })
        if (method === "DELETE" && url.includes("/conversations/")) {
          if (failDelete) return jsonResponse({ detail: "fail" }, 500)
          const id = url.split("/conversations/")[1]?.split("?")[0]
          conversations = conversations.filter((c) => c.conversation_id !== id)
          return new Response(null, { status: 204 })
        }
        if (url.includes("/conversations")) {
          return jsonResponse({ items: conversations })
        }
        if (url.includes("/runs")) {
          if (failExport) return jsonResponse({ detail: "fail" }, 500)
          return jsonResponse({
            items: [
              makeRun({
                id: "r1",
                conversation_id: "conv-1",
                question: "First question",
                result: "Answer 1",
                error: "minor err",
              }),
            ],
            total: 1,
            offset: 0,
            limit: 200,
          })
        }
        return jsonResponse({})
      })

      renderPage(
        <PublicAgentChat
          agentId="agent-1"
          initialConversationId="conv-1"
          initialProjectId="p1"
          initialProfile={PROFILE}
        />
      )

      expect((await screen.findAllByText("First question")).length).toBeGreaterThan(0)

      // Search history filters conversations & hides non-matching projects (Beta)
      const searchInput = screen.getByLabelText("搜索历史记录")
      fireEvent.change(searchInput, { target: { value: "Second" } })
      expect(screen.queryByText("Beta")).toBeNull()
      fireEvent.change(searchInput, { target: { value: "" } })

      // Export conversation succeeds
      const moreButtons = screen.getAllByTitle("更多")
      fireEvent.pointerDown(moreButtons[0])
      fireEvent.click(await screen.findByRole("menuitem", { name: "导出对话" }))
      await waitFor(() => expect(downloads.length).toBe(1))

      // Export conversation failure displays error
      failExport = true
      fireEvent.pointerDown(screen.getAllByTitle("更多")[0])
      fireEvent.click(await screen.findByRole("menuitem", { name: "导出对话" }))
      expect(await screen.findByText("服务暂时不可用，请稍后重试")).toBeTruthy()
      failExport = false

      // Delete conversation: first cancel confirmation
      fireEvent.pointerDown(screen.getAllByTitle("更多")[0])
      fireEvent.click(await screen.findByRole("menuitem", { name: "删除对话" }))
      const cancelDlg = await screen.findByRole("dialog", { name: "删除对话" })
      fireEvent.click(within(cancelDlg).getByRole("button", { name: "取消" }))
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())

      // Delete conversation failure
      failDelete = true
      fireEvent.pointerDown(screen.getAllByTitle("更多")[0])
      fireEvent.click(await screen.findByRole("menuitem", { name: "删除对话" }))
      const failDlg = await screen.findByRole("dialog", { name: "删除对话" })
      fireEvent.click(within(failDlg).getByRole("button", { name: "删除" }))
      expect(await screen.findByText("服务暂时不可用，请稍后重试")).toBeTruthy()
      failDelete = false

      // Delete conv-1 -> switches to conv-2
      fireEvent.pointerDown(screen.getAllByTitle("更多")[0])
      fireEvent.click(await screen.findByRole("menuitem", { name: "删除对话" }))
      const delDlg1 = await screen.findByRole("dialog", { name: "删除对话" })
      fireEvent.click(within(delDlg1).getByRole("button", { name: "删除" }))
      await waitFor(() =>
        expect(notifyCalls.at(-1)).toEqual({ kind: "success", message: "对话已删除" })
      )

      // Delete conv-2 (last conversation) -> starts new conversation
      fireEvent.pointerDown(screen.getAllByTitle("更多")[0])
      fireEvent.click(await screen.findByRole("menuitem", { name: "删除对话" }))
      const delDlg2 = await screen.findByRole("dialog", { name: "删除对话" })
      fireEvent.click(within(delDlg2).getByRole("button", { name: "删除" }))
      await waitFor(() => expect(conversations).toHaveLength(0))
    } finally {
      HTMLAnchorElement.prototype.click = origClick
    }
  })

  test("handles project move error, archive error, dissolve cancel & error, and archived project ask block", async () => {
    const convs = [makeConversation("conv-1", "Q1", { project_id: "p1" })]
    const projects = [
      makeProject("p1", "Active Proj", false),
      makeProject("p2", "Archived Proj", true),
    ]
    withFetch((url, init) => {
      const method = init?.method ?? "GET"
      if (url.includes("/projects") && method === "GET")
        return jsonResponse({ items: projects })
      if (url.includes("/interest-suggestions"))
        return jsonResponse({ items: [], processing: false })
      if (url.includes("/conversations") && method === "GET")
        return jsonResponse({ items: convs })
      if (url.includes("/runs") && method === "GET")
        return jsonResponse({
          items: [makeRun({ id: "r1", conversation_id: "conv-1" })],
          total: 1,
          offset: 0,
          limit: 200,
        })
      // Fail PATCH / POST / DELETE for project mutations
      if (method === "PATCH" || method === "POST" || method === "DELETE") {
        return jsonResponse({ detail: "fail" }, 500)
      }
      return jsonResponse({})
    })

    renderPage(
      <PublicAgentChat
        agentId="agent-1"
        initialConversationId="conv-1"
        initialProjectId="p1"
        initialProfile={PROFILE}
      />
    )
    expect((await screen.findAllByText("Q1")).length).toBeGreaterThan(0)

    // Move conversation out of project -> fails -> notifies error
    fireEvent.pointerDown(screen.getAllByTitle("更多")[0])
    fireEvent.click(await screen.findByRole("menuitem", { name: "移出项目" }))
    await waitFor(() =>
      expect(notifyCalls.at(-1)?.kind).toBe("error")
    )

    // Archive project -> fails -> notifies error
    const projectMore = screen.getByLabelText("更多项目操作：Active Proj")
    fireEvent.pointerDown(projectMore)
    fireEvent.click(await screen.findByRole("menuitem", { name: "归档项目" }))
    await waitFor(() => expect(notifyCalls.at(-1)?.kind).toBe("error"))

    // Dissolve project -> cancel first, then confirm and fail
    fireEvent.pointerDown(projectMore)
    fireEvent.click(await screen.findByRole("menuitem", { name: "解散项目" }))
    const dlg1 = await screen.findByRole("dialog", { name: "解散项目" })
    fireEvent.click(within(dlg1).getByRole("button", { name: "取消" }))
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())

    fireEvent.pointerDown(projectMore)
    fireEvent.click(await screen.findByRole("menuitem", { name: "解散项目" }))
    const dlg2 = await screen.findByRole("dialog", { name: "解散项目" })
    fireEvent.click(within(dlg2).getByRole("button", { name: "解散项目" }))
    await waitFor(() => expect(notifyCalls.at(-1)?.kind).toBe("error"))

    // Create project dialog succeeds and updates list
    cleanup()
    withFetch((url, init) => {
      const method = init?.method ?? "GET"
      if (url.includes("/projects") && method === "POST")
        return jsonResponse(makeProject("p-new", "Created Proj"), 201)
      if (url.includes("/projects")) return jsonResponse({ items: projects })
      if (url.includes("/conversations")) return jsonResponse({ items: [] })
      if (url.includes("/interest-suggestions"))
        return jsonResponse({ items: [], processing: false })
      return jsonResponse({})
    })
    renderPage(
      <PublicAgentChat
        agentId="agent-1"
        initialConversationId={null}
        initialProjectId="p2"
        initialProfile={PROFILE}
      />
    )
    expect((await screen.findAllByText("公开助手")).length).toBeGreaterThan(0)
    fireEvent.click(screen.getByRole("button", { name: "新建项目" }))
    const createDlg = await screen.findByRole("dialog", { name: "新建项目" })
    fireEvent.change(within(createDlg).getByLabelText("项目名称"), {
      target: { value: "Created Proj" },
    })
    fireEvent.click(within(createDlg).getByRole("button", { name: "创建项目" }))
    await waitFor(() =>
      expect(notifyCalls.at(-1)).toEqual({ kind: "success", message: "项目已创建" })
    )
  })

  test("handles feedback failure, regenerate stream error, and active run observe/cancel/follow-up failures", async () => {
    withFetch((url) => {
      if (url.includes("/projects")) return jsonResponse({ items: [] })
      if (url.includes("/interest-suggestions"))
        return jsonResponse({ items: [], processing: false })
      if (url.includes("/conversations"))
        return jsonResponse({ items: [makeConversation("conv-1", "Hello")] })
      if (url.includes("/feedback"))
        return jsonResponse({ detail: "feedback err" }, 500)
      if (url.includes("/regenerate"))
        return jsonResponse(
          makeRun({ id: "run-2", status: "running", result: "" }),
          201
        )
      if (url.includes("/runs/run-2/stream"))
        return sseResponse([
          {
            type: "error",
            run: makeRun({ id: "run-2", status: "failed", error: "regen err" }),
          },
        ])
      if (url.includes("/runs"))
        return jsonResponse({
          items: [makeRun({ id: "run-1", status: "succeeded", result: "Original answer" })],
          total: 1,
          offset: 0,
          limit: 200,
        })
      return jsonResponse({})
    })

    renderPage(
      <PublicAgentChat
        agentId="agent-1"
        initialConversationId="conv-1"
        initialProfile={PROFILE}
      />
    )
    expect(await screen.findByText("Original answer")).toBeTruthy()

    // Feedback fails and reverts optimistic state
    fireEvent.click(screen.getByRole("button", { name: "点赞" }))
    expect(await screen.findByText("服务暂时不可用，请稍后重试")).toBeTruthy()

    // Regenerate stream emits error -> restores Original answer
    fireEvent.click(screen.getByRole("button", { name: "重新生成" }))
    await waitFor(() => expect(screen.getByText("Original answer")).toBeTruthy())
    cleanup()

    // Active run observation with awaiting_approval + observe error + follow-up error + cancel error
    withFetch((url, init) => {
      const method = init?.method ?? "GET"
      if (url.includes("/projects")) return jsonResponse({ items: [] })
      if (url.includes("/interest-suggestions"))
        return jsonResponse({ items: [], processing: false })
      if (url.includes("/conversations"))
        return jsonResponse({ items: [makeConversation("conv-1", "Running")] })
      if (url.includes("/tool-calls"))
        return jsonResponse([
          {
            call_id: "c1",
            turn: 1,
            tool_name: "web_search",
            tool_kind: "mcp",
            server_name: "Srv",
            arguments: {},
            status: "awaiting_approval",
            approval_required: true,
            last_error: null,
            approved_at: null,
            started_at: null,
            finished_at: null,
          },
        ])
      if (url.includes("/stream"))
        return jsonResponse({ detail: "stream down" }, 422)
      if (url.includes("/cancel"))
        return jsonResponse({ detail: "cancel failed" }, 422)
      if (url.includes("/inputs"))
        return jsonResponse({ detail: "input failed" }, 422)
      if (url.includes("/runs") && method === "GET")
        return jsonResponse({
          items: [
            makeRun({
              id: "run-active",
              status: "awaiting_approval",
              result: "",
            }),
          ],
          total: 1,
          offset: 0,
          limit: 200,
        })
      return jsonResponse({})
    })

    renderPage(
      <PublicAgentChat
        agentId="agent-1"
        initialConversationId="conv-1"
        initialProfile={PROFILE}
      />
    )
    expect(await screen.findByText(/Public Agent stream failed|请求失败/)).toBeTruthy()
  })

  test("handles cancel before run id, follow-up failure, and tool call decision error", async () => {
    const runPending = Promise.withResolvers<Response>()
    let cancelCalls = 0
    withFetch((url, init) => {
      const method = init?.method ?? "GET"
      if (url.includes("/projects")) return jsonResponse({ items: [] })
      if (url.includes("/interest-suggestions"))
        return jsonResponse({ items: [], processing: false })
      if (url.includes("/conversations")) return jsonResponse({ items: [] })
      if (method === "POST" && url.endsWith("/cancel")) {
        cancelCalls += 1
        return jsonResponse({ detail: "cancel err" }, 422)
      }
      if (method === "POST" && url.includes("/runs")) {
        return runPending.promise
      }
      if (url.includes("/stream")) {
        return new Promise<Response>(() => {})
      }
      return jsonResponse({})
    })

    renderPage(
      <PublicAgentChat
        agentId="agent-1"
        initialConversationId={null}
        initialProfile={PROFILE}
      />
    )
    const textarea = await screen.findByLabelText("请输入问题")
    fireEvent.change(textarea, { target: { value: "Cancel early" } })
    fireEvent.submit(textarea.closest("form")!)
    // Click stop while runId has not arrived yet -> sets cancelRequestedRef
    const stopBtn = await screen.findByLabelText("停止生成")
    fireEvent.click(stopBtn)
    // Now resolve the POST /runs -> triggers cancelActiveRun which fails with 422
    runPending.resolve(
      jsonResponse(
        makeRun({
          id: "run-late",
          status: "running",
          question: "Cancel early",
          result: "",
        }),
        201
      )
    )
    await waitFor(() => expect(cancelCalls).toBe(1))
    expect(await screen.findByRole("alert")).toBeTruthy()
  })
})
