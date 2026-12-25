/* @jsxImportSource react */
import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react"

import { AgentApiDocumentation } from "@/components/agents/agent-api-documentation"
import { OpenAiApiReference } from "@/components/apps/api-reference"
import { WorkflowApiDocumentation } from "@/components/workflows/workflow-api-documentation"

import {
  jsonResponse,
  makeSession,
  mockUseSession,
  renderPage,
  withFetch,
} from "./helpers/dom"

const session = makeSession()
mockUseSession(session)

async function copyFrom(name: string) {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name }))
  })
  return navigator.clipboard.readText()
}

beforeEach(() => {
  const testWindow = window as unknown as {
    happyDOM: { setURL: (url: string) => void }
  }
  testWindow.happyDOM.setURL("https://nexaflow.example/agent-api/agent-1")
  Object.assign(session, {
    token: "session-token",
    isSessionRestored: true,
  })
})

afterEach(() => {
  cleanup()
})

describe("API documentation browser session", () => {
  test("shows a copy failure and lets the user retry", async () => {
    const originalClipboard = navigator.clipboard
    let attempts = 0
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: async () => {
          if (++attempts === 1) throw new Error("Clipboard denied")
        },
      },
      configurable: true,
    })
    withFetch(() =>
      jsonResponse({
        agent_id: "agent-1",
        agent_name: "Support Agent",
        base_path: "/v1",
      })
    )
    try {
      renderPage(<AgentApiDocumentation agentId="agent-1" />)
      fireEvent.click(
        await screen.findByRole("button", { name: "复制 Base URL" })
      )
      fireEvent.click(await screen.findByRole("button", { name: "复制失败" }))
      await screen.findByRole("button", { name: "已复制" })
      expect(attempts).toBe(2)
    } finally {
      Object.defineProperty(navigator, "clipboard", {
        value: originalClipboard,
        configurable: true,
      })
    }
  })

  test("opens Agent documentation without asking for an API key", async () => {
    let requestedUrl = ""
    let authorization = ""
    withFetch((url, init) => {
      requestedUrl = url
      authorization = new Headers(init?.headers).get("Authorization") ?? ""
      return jsonResponse({
        agent_id: "agent-1",
        agent_name: "Support Agent",
        base_path: "/v1",
      })
    })

    renderPage(<AgentApiDocumentation agentId="agent-1" />)

    await waitFor(() => expect(screen.getByText("Support Agent")).toBeTruthy())
    expect(requestedUrl).toBe("/api/v1/public/agents/agent-1/documentation")
    expect(authorization).toBe("Bearer session-token")
    expect(screen.getByText("POST /v1/responses")).toBeTruthy()
    const example = screen.getByRole("tabpanel", { name: "Responses API" })
    expect(example.textContent).toContain(
      'base_url="https://nexaflow.example/v1"'
    )
    expect(example.textContent).toContain('model="agent-1"')
    expect(example.textContent).toContain(
      'api_key=os.environ["NEXAFLOW_APP_KEY"]'
    )
    expect(example.textContent).not.toContain("session-token")
    expect(example.textContent).toContain("stream=True")
    expect(example.textContent).toContain("response.output_text.delta")
    expect(example.textContent).toContain(
      'print(event.delta, end="", flush=True)'
    )
    expect(await copyFrom("复制代码")).toBe(example.textContent)
    fireEvent.click(screen.getByRole("tab", { name: "长期记忆" }))
    expect(screen.getByText("DELETE /v1/memories")).toBeTruthy()
    const memory = screen.getByRole("tabpanel", { name: "长期记忆" })
    expect(memory.textContent).toContain('extra_body={"use_memory": True}')
    expect(memory.textContent).toContain('"X-NexaFlow-User": user')
    expect(memory.textContent).toContain("if input(")
    expect(memory.textContent).not.toContain("session-token")
    expect(document.body.textContent).not.toMatch(
      /NDJSON|\/runs|原生 API|\/agent-api\//
    )
    expect(screen.queryByText("使用 API Key 查看文档")).toBeNull()
    expect(screen.queryByText("更换 API Key")).toBeNull()
  })

  test("copies the workflow SDK configuration without asking for an API key", async () => {
    let requestedUrl = ""
    withFetch((url) => {
      requestedUrl = url
      return jsonResponse({
        workflow_id: "workflow-1",
        workflow_name: "Release Workflow",
        base_path: "/v1",
      })
    })

    renderPage(<WorkflowApiDocumentation workflowId="workflow-1" />)

    await waitFor(() =>
      expect(screen.getByText("Release Workflow")).toBeTruthy()
    )
    expect(requestedUrl).toBe(
      "/api/v1/public/workflows/workflow-1/documentation"
    )
    expect(screen.queryByText("使用 API Key 查看文档")).toBeNull()
    expect(document.body.textContent).not.toMatch(
      /NDJSON|\/runs|原生 API|\/workflow-api\//
    )
    const sdk = screen.getByRole("tabpanel", { name: "Responses API" })
    expect(sdk.textContent).toContain('model="workflow-1"')
    expect(sdk.textContent).toContain("client.responses.create(")
    expect(await copyFrom("复制 Base URL")).toBe("https://nexaflow.example/v1")
    expect(await copyFrom("复制应用 ID")).toBe("workflow-1")
    expect(screen.queryByRole("tab", { name: "长期记忆" })).toBeNull()
  })

  test("switches SDK examples and copies the interactive flow with explicit approval", async () => {
    renderPage(
      <OpenAiApiReference applicationId="workflow-1" type="workflow" />
    )
    fireEvent.keyDown(screen.getByRole("tab", { name: "Responses API" }), {
      key: "ArrowRight",
    })
    expect(screen.getByText("GET /v1/responses/{response_id}")).toBeTruthy()
    expect(
      screen.getByText("POST /v1/responses/{response_id}/cancel")
    ).toBeTruthy()
    const background = screen.getByRole("tabpanel", { name: "后台任务" })
    expect(screen.getByText(/不能同时传入 stream=True/)).toBeTruthy()
    expect(background.textContent).toContain("background=True")
    expect(background.textContent).toContain(
      "client.responses.retrieve(response.id)"
    )
    expect(background.textContent).toContain(
      "client.responses.cancel(response.id)"
    )

    fireEvent.click(screen.getByRole("tab", { name: "交互续跑" }))
    const resume = screen.getByRole("tabpanel", { name: "交互续跑" })
    expect(resume.textContent).toContain('call.name == "submit_form"')
    expect(resume.textContent).toContain("fields 中的 variable")
    expect(resume.textContent).toContain('call.name == "approve_tool"')
    expect(resume.textContent).toContain(
      'print(args["name"], args["server_label"], args["argument_types"])'
    )
    expect(resume.textContent).toContain("approved = input(")
    expect(resume.textContent).toContain('{"approve": approved}')
    expect(resume.textContent).toContain("previous_response_id=response.id")
    expect(resume.textContent).toContain('"type": "function_call_output"')
    expect(resume.textContent).toContain('"call_id": call.call_id')
    expect(resume.textContent).toContain('"output": json.dumps(result)')
    expect(await copyFrom("复制代码")).toBe(resume.textContent)

    fireEvent.click(screen.getByRole("tab", { name: "Chat Completions" }))
    expect(screen.getByText("POST /v1/chat/completions")).toBeTruthy()
    const chat = screen.getByRole("tabpanel", { name: "Chat Completions" })
    expect(chat.textContent).toContain("client.chat.completions.create(")
    expect(chat.textContent).toContain('model="workflow-1"')
    expect(chat.textContent).toContain("stream=True")
    expect(chat.textContent).toContain("chunk.choices[0].delta.content")
    fireEvent.click(screen.getByRole("tab", { name: "Chat 后台与交互" }))
    expect(
      screen.getByText("GET /v1/chat/completions/{completion_id}")
    ).toBeTruthy()
    expect(
      screen.getByText("POST /v1/chat/completions/{completion_id}/cancel")
    ).toBeTruthy()
    const tasks = await copyFrom("复制代码")
    expect(tasks).toContain('"background": True')
    expect(tasks).toContain("chat.retrieve(response.id)")
    expect(tasks).toContain('"previous_completion_id": response.id')
    expect(tasks).toContain('"tool_call_id": tool.id')
    expect(tasks).toContain("approved = input(")
    fireEvent.click(screen.getByRole("tab", { name: "文件与图片" }))
    const files = await copyFrom("复制代码")
    expect(files).toContain('"type": "input_file"')
    expect(files).toContain('"type": "input_image"')
    expect(files).toContain("data:image/png;base64,")
    fireEvent.click(screen.getByRole("tab", { name: "应用信息" }))
    expect(screen.getByText("GET /v1/models")).toBeTruthy()
    expect(screen.getByText("GET /v1/models/{model_id}")).toBeTruthy()
    const models = screen.getByRole("tabpanel", { name: "应用信息" })
    expect(models.textContent).toContain('client.models.retrieve("workflow-1")')
  })

  test("keeps the API key change button named after unlocking without a session", async () => {
    Object.assign(session, { token: null, isSessionRestored: true })
    withFetch((url, init) => {
      expect(url).toBe("/v1/models/agent-1")
      expect(init?.credentials).toBe("omit")
      expect(new Headers(init?.headers).get("Authorization")).toBe(
        "Bearer test-key"
      )
      return jsonResponse({
        id: "agent-1",
        name: "Support Agent",
        application_type: "agent",
      })
    })

    renderPage(<AgentApiDocumentation agentId="agent-1" />)

    expect(screen.queryByText("POST /v1/responses")).toBeNull()
    fireEvent.change(screen.getByPlaceholderText("nxf_..."), {
      target: { value: "test-key" },
    })
    fireEvent.click(screen.getByRole("button", { name: "验证并查看" }))
    const change = await screen.findByRole("button", { name: "更换 API Key" })
    expect(change.getAttribute("aria-label")).toBe("更换 API Key")
    expect(screen.getByText("POST /v1/responses")).toBeTruthy()
    expect(document.body.textContent).not.toContain("test-key")
    fireEvent.click(change)
    expect(screen.getByText("使用 API Key 查看文档")).toBeTruthy()
    expect(screen.queryByText("POST /v1/responses")).toBeNull()
  })

  test("requires a matching published workflow before revealing its examples", async () => {
    Object.assign(session, { token: null })
    const model = {
      id: "workflow-1",
      name: "Release",
      application_type: "workflow",
    }
    const replies = [
      { ...model, id: "another" },
      { ...model, application_type: "agent" },
      { ...model, name: "" },
      model,
    ]
    withFetch((url) => {
      expect(url).toBe("/v1/models/workflow-1")
      return jsonResponse(replies.shift())
    })
    renderPage(<WorkflowApiDocumentation workflowId="workflow-1" />)
    fireEvent.change(screen.getByPlaceholderText("nxf_..."), {
      target: { value: "workflow-key" },
    })
    const submit = screen.getByRole("button", { name: "验证并查看" })
    for (let i = 0; i < 3; i++) {
      fireEvent.click(submit)
      await screen.findByRole("alert")
      expect(screen.queryByText("POST /v1/responses")).toBeNull()
      expect(screen.queryByText("Release")).toBeNull()
    }
    fireEvent.click(submit)
    await screen.findByText("Release")
    expect(screen.getByText("POST /v1/responses")).toBeTruthy()
    expect(document.body.textContent).not.toContain("workflow-key")
  })

  test("falls back to API-key unlock when the session has no access", async () => {
    withFetch(() => jsonResponse({ detail: "Agent not found." }, 404))

    renderPage(<AgentApiDocumentation agentId="agent-1" />)

    await waitFor(() =>
      expect(screen.getByText("使用 API Key 查看文档")).toBeTruthy()
    )
  })
})
