/* @jsxImportSource react */
import { afterEach, describe, expect, test } from "bun:test"
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react"

import { PublicWorkflowChat } from "@/components/workflows/public-workflow-chat"
import type {
  ExternalWorkflowProgress,
  ExternalWorkflowRun,
  PublicWorkflowConversation,
  PublicWorkflowProfile,
} from "@/lib/api/public-workflows"
import {
  jsonResponse,
  makeSession,
  mockNextNavigation,
  mockUseSession,
  renderPage,
  resetFetch,
  withFetch,
} from "./helpers/dom"
import { sseResponse } from "./helpers/run-stream"

const notifications: Array<{ type: string; msg: string }> = []
mockUseSession(
  makeSession({
    notify: (type: string, msg: string) => notifications.push({ type, msg }),
  })
)
mockNextNavigation()

afterEach(() => {
  cleanup()
  resetFetch()
  notifications.length = 0
})

function makeProfile(
  overrides: Partial<PublicWorkflowProfile> = {}
): PublicWorkflowProfile {
  return {
    id: "wf-1",
    name: "客服工作流",
    description: "自动处理客户问题",
    interaction_config: {
      prologue: "你好，有什么可以帮您？",
      tts_type: "BROWSER",
      stt_type: "BROWSER",
      file_upload: true,
      file_upload_setting: { file_upload_type: ["document", "image"] },
      user_input_title: "",
    },
    ...overrides,
  }
}

function makeRun(
  overrides: Partial<ExternalWorkflowRun> = {}
): ExternalWorkflowRun {
  return {
    id: "run-1",
    conversation_id: "conv-1",
    inputs: { question: "查询订单状态" },
    outputs: { result: "订单已发货" },
    status: "succeeded",
    error: null,
    progress: [],
    pending_form: null,
    created_at: "2026-11-17T00:00:00Z",
    updated_at: "2026-11-17T00:00:00Z",
    started_at: "2026-11-17T00:00:00Z",
    finished_at: "2026-11-17T00:00:01Z",
    feedback: null,
    ...overrides,
  }
}

function makeConversation(
  overrides: Partial<PublicWorkflowConversation> = {}
): PublicWorkflowConversation {
  return {
    conversation_id: "conv-1",
    inputs: { question: "查询订单状态" },
    outputs: { result: "订单已发货" },
    status: "succeeded",
    run_count: 1,
    created_at: "2026-11-17T00:00:00Z",
    updated_at: "2026-11-17T00:00:00Z",
    ...overrides,
  }
}

describe("PublicWorkflowChat coverage", () => {
  test("renders unavailable error screen when profile fails to load", async () => {
    withFetch(() => jsonResponse({ detail: "not found" }, 404))
    renderPage(<PublicWorkflowChat workflowId="wf-missing" />)
    expect(await screen.findByText("无法打开公开对话")).toBeTruthy()
    expect(screen.getByText("此工作流未发布或不可访问。")).toBeTruthy()
  })

  test("renders all execution progress statuses, node errors, failed run, search, export, delete, and mobile history drawer", async () => {
    const origCreateObjectURL = URL.createObjectURL
    const origRevokeObjectURL = URL.revokeObjectURL
    URL.createObjectURL = () => "blob:mock-export"
    URL.revokeObjectURL = () => undefined

    try {
      const progress: ExternalWorkflowProgress[] = [
        {
          id: "p-1",
          node_id: "n-1",
          node_title: "正在执行节点",
          node_type: "llm",
          status: "running",
          error: null,
          duration_ms: null,
          inputs: { q: "hi" },
          outputs: {},
        },
        {
          id: "p-2",
          node_id: "n-2",
          node_title: null,
          node_type: "form-node",
          status: "awaiting_input",
          error: null,
          duration_ms: null,
          inputs: {},
          outputs: {},
        },
        {
          id: "p-3",
          node_id: "n-3",
          node_title: "子任务",
          node_type: "agent",
          status: "awaiting_child",
          error: null,
          duration_ms: null,
        },
        {
          id: "p-4",
          node_id: "n-4",
          node_title: "工具审批",
          node_type: "tool",
          status: "awaiting_approval",
          error: null,
          duration_ms: null,
        },
        {
          id: "p-5",
          node_id: "n-5",
          node_title: "失败节点",
          node_type: "http",
          status: "failed",
          error: "Workflow HTTP write outcome is unknown.",
          duration_ms: 42,
          inputs: { url: "https://example.com" },
          outputs: { status: 500 },
        },
        {
          id: "p-6",
          node_id: "n-6",
          node_title: "跳过节点",
          node_type: "reply-node",
          status: "skipped",
          error: null,
          duration_ms: null,
        },
        {
          id: "p-7",
          node_id: "n-7",
          node_title: "完成有耗时",
          node_type: "llm",
          status: "succeeded",
          error: null,
          duration_ms: 120,
          inputs: {},
          outputs: { text: "ok" },
        },
        {
          id: "p-8",
          node_id: "n-8",
          node_title: "完成无耗时",
          node_type: "end",
          status: "succeeded",
          error: null,
          duration_ms: null,
        },
      ]

      const runWithProgress = makeRun({
        id: "run-1",
        status: "failed",
        outputs: { result: "已生成的部分内容" },
        error: "Workflow deadline exceeded.",
        progress,
      })
      const runFailedNoErr = makeRun({
        id: "run-2",
        inputs: {},
        outputs: {},
        status: "failed",
        error: null,
        progress: [],
      })

      let convs: PublicWorkflowConversation[] = [
        makeConversation({
          conversation_id: "conv-1",
          inputs: { question: "订单查询" },
          outputs: { result: "已经发货" },
        }),
        makeConversation({
          conversation_id: "conv-2",
          inputs: { question: "退货流程" },
          outputs: {},
        }),
      ]
      let deletedId = ""

      withFetch((url, init) => {
        if (url.endsWith("/profile")) return jsonResponse(makeProfile())
        if (url.endsWith("/conversations")) return jsonResponse({ items: convs })
        if (
          url.includes("/conversations/conv-1") &&
          init?.method === "DELETE"
        ) {
          deletedId = "conv-1"
          convs = convs.filter((c) => c.conversation_id !== "conv-1")
          return new Response(null, { status: 204 })
        }
        if (url.includes("/runs?")) {
          if (url.includes("conversation_id=conv-1")) {
            return jsonResponse({
              items: [runWithProgress, runFailedNoErr],
              total: 2,
            })
          }
          return jsonResponse({ items: [], total: 0 })
        }
        throw new Error(`Unexpected: ${url}`)
      })

      renderPage(
        <PublicWorkflowChat
          workflowId="wf-1"
          initialConversationId="conv-1"
        />
      )

      // All progress statuses rendered
      await screen.findByText("正在执行节点")
      expect(screen.getByText("等待填写表单")).toBeTruthy()
      expect(screen.getByText("等待执行")).toBeTruthy()
      expect(screen.getByText("等待工具调用确认")).toBeTruthy()
      expect(screen.getByText("已跳过")).toBeTruthy()
      expect(screen.getByText("120 毫秒")).toBeTruthy()
      expect(screen.getByText("完成")).toBeTruthy()
      expect(screen.getAllByText(/HTTP 写入结果不确定/).length).toBeGreaterThanOrEqual(1)
      expect(screen.getByText("已生成的部分内容")).toBeTruthy()
      expect(screen.getByText("工作流运行超时。")).toBeTruthy()
      expect(screen.getByText("运行失败")).toBeTruthy()

      // Toggle execution process details
      const processSummary = screen.getByText("执行过程")
      fireEvent.click(processSummary)

      // Search conversations in sidebar: no match -> match -> clear
      const searchInput = screen.getByLabelText("搜索历史记录")
      fireEvent.change(searchInput, { target: { value: "不存在的关键字" } })
      expect(screen.getByText("暂无匹配的历史记录")).toBeTruthy()
      fireEvent.change(searchInput, { target: { value: "发货" } })
      expect(screen.getByText("订单查询")).toBeTruthy()
      fireEvent.change(searchInput, { target: { value: "" } })

      // Export conversation from sidebar More menu
      const moreButtons = screen.getAllByRole("button", { name: "更多" })
      fireEvent.pointerDown(moreButtons[0]!)
      fireEvent.click(moreButtons[0]!)
      fireEvent.click(await screen.findByRole("menuitem", { name: "导出对话" }))
      await waitFor(() =>
        expect(screen.queryByRole("menuitem", { name: "导出对话" })).toBeNull()
      )

      // Delete conversation -> cancel confirm first, then confirm
      fireEvent.pointerDown(moreButtons[0]!)
      fireEvent.click(moreButtons[0]!)
      fireEvent.click(await screen.findByRole("menuitem", { name: "删除对话" }))
      fireEvent.click(await screen.findByRole("button", { name: "取消" }))
      expect(deletedId).toBe("")

      fireEvent.pointerDown(moreButtons[0]!)
      fireEvent.click(moreButtons[0]!)
      fireEvent.click(await screen.findByRole("menuitem", { name: "删除对话" }))
      fireEvent.click(await screen.findByRole("button", { name: "删除" }))
      await waitFor(() => expect(deletedId).toBe("conv-1"))
      expect(notifications.some((n) => n.msg === "对话已删除")).toBe(true)

      // Open mobile history drawer and close it
      fireEvent.click(screen.getByRole("button", { name: "打开历史记录" }))
      const closeButtons = await screen.findAllByRole("button", {
        name: "关闭",
      })
      fireEvent.click(closeButtons[0]!)

      // New conversation button in header
      fireEvent.click(
        screen.getAllByRole("button", { name: "新建对话" })[0]!
      )
      await screen.findByText("开始新对话")
    } finally {
      URL.createObjectURL = origCreateObjectURL
      URL.revokeObjectURL = origRevokeObjectURL
    }
  })

  test("handles file attachments (upload, drop, paste, remove), streaming events (waiting, progress upsert, answer_delta dedupe, complete), regenerate, and feedback", async () => {
    let runCounter = 0
    let feedbackCalls = 0
    let regenAttempt = 0
    let uploadCalled = false

    const baseSucceeded = makeRun({
      id: "run-1",
      conversation_id: "conv-new",
      status: "succeeded",
      outputs: { result: "最终回答" },
      progress: [],
    })

    withFetch((url, init) => {
      if (url.endsWith("/profile")) return jsonResponse(makeProfile())
      if (url.endsWith("/conversations"))
        return jsonResponse({
          items: [makeConversation({ conversation_id: "conv-new" })],
        })
      if (url.endsWith("/uploads") && init?.method === "POST") {
        uploadCalled = true
        return jsonResponse([
          {
            id: "up-1",
            filename: "note.txt",
            content_type: "text/plain",
            size_bytes: 12,
            category: "document",
          },
        ])
      }
      if (url.endsWith("/runs") && init?.method === "POST") {
        runCounter += 1
        if (runCounter === 1) {
          return jsonResponse({
            ...baseSucceeded,
            id: "run-stream",
            status: "queued",
            outputs: {},
          })
        }
        // Second run returns already-succeeded immediately
        return jsonResponse({
          ...baseSucceeded,
          id: "run-instant",
          status: "succeeded",
          outputs: { result: "秒回答案" },
        })
      }
      if (url.includes("/runs/run-stream/stream")) {
        return sseResponse([
          {
            type: "waiting",
            sequence: 1,
            waiting: { kind: "model_capacity", position: 1 },
          },
          {
            type: "progress",
            sequence: 2,
            event: {
              id: "prog-1",
              node_id: "llm-1",
              node_title: "大模型",
              node_type: "llm",
              status: "running",
              error: null,
              duration_ms: null,
            },
          },
          {
            type: "progress",
            sequence: 3,
            event: {
              id: "prog-1",
              node_id: "llm-1",
              node_title: "大模型",
              node_type: "llm",
              status: "succeeded",
              error: null,
              duration_ms: 88,
            },
          },
          {
            type: "answer_delta",
            stream_epoch: "ep-1",
            live_sequence: "0002",
            node_id: "llm-1",
            delta: "你好",
          },
          // Older live_sequence should be ignored
          {
            type: "answer_delta",
            stream_epoch: "ep-1",
            live_sequence: "0001",
            node_id: "llm-1",
            delta: "重复",
          },
          {
            type: "answer_delta",
            stream_epoch: "ep-1",
            live_sequence: "0003",
            node_id: "llm-1",
            delta: "世界",
          },
          {
            type: "complete",
            sequence: 4,
            run: {
              ...baseSucceeded,
              id: "run-stream",
              status: "succeeded",
              outputs: { result: "你好世界" },
            },
          },
        ])
      }
      if (url.includes("/regenerate") && init?.method === "POST") {
        regenAttempt += 1
        if (regenAttempt === 1) {
          return jsonResponse({
            ...baseSucceeded,
            id: "run-regen-fail",
            status: "queued",
            outputs: {},
          })
        }
        if (regenAttempt === 2) {
          return jsonResponse({ detail: "boom" }, 500)
        }
        return jsonResponse({
          ...baseSucceeded,
          id: "run-regen-ok",
          status: "queued",
          outputs: {},
        })
      }
      if (url.includes("/runs/run-regen-fail/stream")) {
        return sseResponse([
          {
            type: "complete",
            sequence: 1,
            run: {
              ...baseSucceeded,
              id: "run-regen-fail",
              status: "failed",
              outputs: {},
              error: "Provider returned status 402: insufficient quota.",
            },
          },
        ])
      }
      if (url.includes("/runs/run-regen-ok/stream")) {
        return sseResponse([
          {
            type: "complete",
            sequence: 1,
            run: {
              ...baseSucceeded,
              id: "run-regen-ok",
              status: "succeeded",
              outputs: { result: "重新生成成功" },
            },
          },
        ])
      }
      if (url.includes("/feedback") && init?.method === "POST") {
        feedbackCalls += 1
        const body = JSON.parse(String(init.body)) as { value: string | null }
        if (feedbackCalls === 2) {
          return jsonResponse({ detail: "feedback error" }, 500)
        }
        return jsonResponse({
          ...baseSucceeded,
          id: "run-regen-ok",
          feedback: body.value,
        })
      }
      if (url.includes("/runs?")) {
        return jsonResponse({
          items: runCounter > 0 ? [{ ...baseSucceeded, id: "run-stream", outputs: { result: "你好世界" } }] : [],
          total: runCounter > 0 ? 1 : 0,
        })
      }
      throw new Error(`Unexpected: ${url}`)
    })

    const view = renderPage(<PublicWorkflowChat workflowId="wf-1" />)
    const textbox = (await screen.findByRole("textbox", {
      name: "请输入问题",
    })) as HTMLTextAreaElement

    // File upload button + input change + drag/drop + paste + remove one attachment
    const attachBtn = screen.getByRole("button", { name: "添加附件" })
    fireEvent.click(attachBtn)
    const fileInput = view.container.querySelector(
      'input[type="file"]'
    ) as HTMLInputElement
    const file1 = new File(["hello"], "note.txt", { type: "text/plain" })
    const file2 = new File(["world"], "extra.txt", { type: "text/plain" })
    fireEvent.change(fileInput, { target: { files: [file1] } })
    expect(screen.getByText("note.txt")).toBeTruthy()

    const form = textbox.closest("form")!
    fireEvent.dragOver(form, { dataTransfer: { types: ["Files"] } })
    fireEvent.drop(form, {
      dataTransfer: { files: [file2], items: [] },
    })
    expect(screen.getByText("extra.txt")).toBeTruthy()

    fireEvent.paste(textbox, {
      clipboardData: {
        files: [new File(["p"], "paste.txt", { type: "text/plain" })],
        items: [],
      },
    })
    expect(screen.getByText("paste.txt")).toBeTruthy()

    // Remove the pasted file
    const removeFileButtons = screen.getAllByRole("button", {
      name: /移除|删除/,
    })
    fireEvent.click(removeFileButtons.at(-1)!)
    expect(screen.queryByText("paste.txt")).toBeNull()

    // Type question and press Enter to submit
    fireEvent.change(textbox, { target: { value: "帮我总结文档" } })
    fireEvent.keyDown(textbox, { key: "Enter", shiftKey: false })

    await screen.findByText("你好世界")
    expect(uploadCalled).toBe(true)

    // Regenerate #1: fails in stream -> restores previous run ("你好世界")
    const regenBtn = await screen.findByRole("button", { name: "重新生成" })
    fireEvent.click(regenBtn)
    await waitFor(() => expect(regenAttempt).toBe(1))
    expect((await screen.findByRole("alert")).textContent).toContain(
      "模型调用失败（HTTP 402）。供应商账户的余额或额度不足。"
    )
    await screen.findByText("你好世界")

    // Regenerate #2: request throws -> restores previous run and shows alert
    fireEvent.click(await screen.findByRole("button", { name: "重新生成" }))
    await waitFor(() => expect(regenAttempt).toBe(2))
    await screen.findByRole("alert")

    // Regenerate #3: succeeds
    fireEvent.click(await screen.findByRole("button", { name: "重新生成" }))
    await screen.findByText("重新生成成功")
    expect(screen.queryByRole("alert")).toBeNull()

    // Feedback: thumbs up succeeds, thumbs down fails and reverts
    const positiveBtn = screen.getByRole("button", { name: "点赞" })
    fireEvent.click(positiveBtn)
    await waitFor(() => expect(feedbackCalls).toBe(1))
    const negativeBtn = screen.getByRole("button", { name: "点踩" })
    fireEvent.click(negativeBtn)
    await waitFor(() => expect(feedbackCalls).toBe(2))

    // Submit a second question that returns immediately succeeded
    fireEvent.change(textbox, { target: { value: "第二个问题" } })
    fireEvent.submit(form)
    await screen.findByText("秒回答案")
  })

  test("submits a pending runtime form and handles form/cancel/approval errors", async () => {
    const formRun = makeRun({
      id: "run-form",
      status: "awaiting_input",
      outputs: {},
      pending_form: {
        runtime_node_id: "rt-form-1",
        content: "补充信息 {{form}}",
        fields: [
          {
            variable: "city",
            name: "城市",
            type: "input",
            is_required: true,
            default_value: "",
            show_default_value: false,
            optionList: [],
          },
        ],
      },
    })
    let formSubmitted = false
    let formFailFirst = true

    withFetch((url, init) => {
      if (url.endsWith("/profile")) return jsonResponse(makeProfile())
      if (url.endsWith("/conversations")) return jsonResponse({ items: [] })
      if (url.includes("/runs?"))
        return jsonResponse({ items: [formRun], total: 1 })
      if (url.includes("/runs/run-form/form") && init?.method === "POST") {
        if (formFailFirst) {
          formFailFirst = false
          return jsonResponse({ detail: "form invalid" }, 400)
        }
        formSubmitted = true
        return jsonResponse({
          ...formRun,
          status: "queued",
          pending_form: null,
        })
      }
      if (url.includes("/runs/run-form/stream")) {
        return sseResponse([
          {
            type: "complete",
            sequence: 2,
            run: {
              ...formRun,
              status: "succeeded",
              pending_form: null,
              outputs: { result: "表单处理完成" },
            },
          },
        ])
      }
      throw new Error(`Unexpected: ${url}`)
    })

    const view = renderPage(
      <PublicWorkflowChat
        workflowId="wf-1"
        initialConversationId="conv-1"
      />
    )

    await screen.findByText("补充信息")
    const cityInput = view.container.querySelector(
      'input[name="city"]'
    ) as HTMLInputElement
    fireEvent.change(cityInput, { target: { value: "上海" } })

    // First attempt errors
    fireEvent.click(screen.getByRole("button", { name: "提交表单" }))
    await screen.findByRole("alert")

    // Second attempt succeeds and streams completion
    fireEvent.click(screen.getByRole("button", { name: "提交表单" }))
    await screen.findByText("表单处理完成")
    expect(formSubmitted).toBe(true)
  })

  test("auto-observes a queued run on load and cancels it via stop button", async () => {
    const runningRun = makeRun({
      id: "run-active",
      status: "running",
      outputs: {},
      progress: [],
    })
    let cancelCalled = false
    let resolveStream!: (res: Response) => void

    withFetch((url, init) => {
      if (url.endsWith("/profile")) return jsonResponse(makeProfile())
      if (url.endsWith("/conversations")) return jsonResponse({ items: [] })
      if (url.includes("/runs?"))
        return jsonResponse({ items: [runningRun], total: 1 })
      if (url.includes("/runs/run-active/stream")) {
        return new Promise<Response>((resolve) => {
          resolveStream = resolve
        })
      }
      if (url.includes("/runs/run-active/cancel") && init?.method === "POST") {
        cancelCalled = true
        return jsonResponse({
          ...runningRun,
          status: "cancelled",
        })
      }
      throw new Error(`Unexpected: ${url}`)
    })

    renderPage(
      <PublicWorkflowChat
        workflowId="wf-1"
        initialConversationId="conv-1"
      />
    )

    const stopBtn = await screen.findByRole("button", { name: "停止生成" })
    fireEvent.click(stopBtn)
    await waitFor(() => expect(cancelCalled).toBe(true))
    // Resolve dangling stream promise cleanly
    resolveStream?.(sseResponse([]))
  })

  test("handles error branches for runs load, run creation, cancel, export, delete, and approval", async () => {
    const convs = [
      makeConversation({
        conversation_id: "conv-err",
        inputs: { question: "错误会话" },
      }),
    ]
    const approvalRun = makeRun({
      id: "run-app",
      conversation_id: "conv-err",
      status: "awaiting_approval",
      outputs: {},
      tool_calls: [
        {
          call_id: "c1",
          turn: 0,
          tool_name: "lookup",
          tool_kind: "mcp",
          server_name: "",
          arguments: {},
          status: "awaiting_approval",
          approval_required: true,
          last_error: null,
          approved_at: null,
          started_at: null,
          finished_at: null,
        },
      ],
    })
    let runsCall = 0
    withFetch((url, init) => {
      if (url.endsWith("/profile")) return jsonResponse(makeProfile())
      if (url.endsWith("/conversations")) return jsonResponse({ items: convs })
      if (url.includes("/runs?")) {
        runsCall += 1
        if (runsCall === 1) return jsonResponse({ items: [approvalRun], total: 1 })
        return jsonResponse({ detail: "export failed" }, 500)
      }
      if (url.includes("/approval")) {
        return jsonResponse({ detail: "approval failed" }, 500)
      }
      if (url.includes("/cancel")) {
        return jsonResponse({ detail: "cancel failed" }, 500)
      }
      if (url.includes("/conversations/conv-err") && init?.method === "DELETE") {
        return jsonResponse({ detail: "delete failed" }, 500)
      }
      if (url.endsWith("/runs") && init?.method === "POST") {
        return jsonResponse({ detail: "create failed" }, 500)
      }
      throw new Error(`Unexpected: ${url}`)
    })

    renderPage(
      <PublicWorkflowChat
        workflowId="wf-1"
        initialConversationId="conv-err"
      />
    )

    // Tool approval reject errors
    const rejectBtn = await screen.findByRole("button", { name: "拒绝" })
    fireEvent.click(rejectBtn)
    await screen.findByRole("alert")

    // Cancel errors
    fireEvent.click(screen.getByRole("button", { name: "停止生成" }))
    await screen.findByRole("alert")

    // Export errors (2nd /runs? fails)
    const moreBtn = screen.getAllByRole("button", { name: "更多" })[0]!
    fireEvent.pointerDown(moreBtn)
    fireEvent.click(moreBtn)
    fireEvent.click(await screen.findByRole("menuitem", { name: "导出对话" }))
    await screen.findByRole("alert")

    // Delete errors
    fireEvent.pointerDown(moreBtn)
    fireEvent.click(moreBtn)
    fireEvent.click(await screen.findByRole("menuitem", { name: "删除对话" }))
    fireEvent.click(await screen.findByRole("button", { name: "删除" }))
    await screen.findByRole("alert")

    // Start new conversation and fail run creation
    fireEvent.click(screen.getAllByRole("button", { name: "新建对话" })[0]!)
    const textbox = screen.getByRole("textbox", { name: "请输入问题" })
    fireEvent.change(textbox, { target: { value: "触发失败" } })
    fireEvent.submit(textbox.closest("form")!)
    await screen.findByRole("alert")
  })
})
