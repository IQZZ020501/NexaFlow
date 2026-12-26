/* @jsxImportSource react */
import { afterEach, expect, test } from "bun:test"
import { AgentChatComposer } from "@/components/agents/agent-chat-composer"
import { zhHans } from "@/i18n"
import {
  cleanup,
  fireEvent,
  mockUseSession,
  renderPage,
  screen,
} from "./helpers/dom"

mockUseSession()
afterEach(cleanup)

async function composer() {
  const submissions: string[] = []
  renderPage(
    <AgentChatComposer
      mode="public"
      isEmptyConversation
      files={[]}
      setFiles={() => {}}
      answering={false}
      isSending={false}
      isRunsLoading={false}
      isReadingFiles={false}
      projectUnavailable={false}
      approvalMode="always_ask"
      onApprovalModeChange={() => {}}
      onDrop={() => {}}
      onClearSendError={() => {}}
      onSubmitDraft={(draft) => submissions.push(draft)}
      onCancelAsk={() => {}}
      t={(key) => zhHans[key]}
    />
  )
  const input = (await screen.findByRole("textbox")) as HTMLTextAreaElement
  function paste(value: string) {
    fireEvent.input(input, { target: { value }, inputType: "insertFromPaste" })
  }
  return { input, paste, submissions }
}

test("renders pasted Markdown in place without editor controls and sends the source", async () => {
  const { input, paste, submissions } = await composer()
  const draft = "## 概要\n\n- **重点**\n- `代码`"
  input.focus()
  const buttons = screen.getAllByRole("button").length
  paste(draft)
  expect(input.value).toBe(draft)
  const editor = screen.getByRole("textbox", { name: "请输入问题" })
  expect(document.activeElement).toBe(editor)
  expect(editor.getAttribute("contenteditable")).toBe("plaintext-only")
  expect(screen.getAllByRole("button")).toHaveLength(buttons)
  expect(screen.queryByRole("button", { name: "Markdown 格式" })).toBeNull()
  expect(screen.getByText("概要").tagName).toBe("H2")
  expect(screen.getByText("重点").tagName).toBe("STRONG")
  expect(screen.getByText("代码").tagName).toBe("CODE")
  fireEvent.keyDown(editor, { key: "Enter", isComposing: true })
  expect(submissions).toEqual([])
  fireEvent.keyDown(editor, { key: "Enter" })
  expect(submissions).toEqual([draft])
})

test("plain paste and typing retain the standard input", async () => {
  const { input, paste } = await composer()
  paste("普通文字\n第二行")
  expect(input.classList.contains("sr-only")).toBe(false)
  expect(input.form?.querySelector("p")).toBeNull()
  fireEvent.input(input, {
    target: { value: "**手写**" },
    inputType: "insertText",
  })
  expect(screen.queryByText("手写")).toBeNull()
  expect(screen.getByRole("textbox")).toBe(input)
})

test("focus, selection and edits keep pasted paragraphs and lists rendered", async () => {
  const { input, paste, submissions } = await composer()
  input.focus()
  paste(
    "已改好，保留原来的输入框外观。\n- 粘贴 **Markdown** 后直接显示渲染结果。\n- 普通文本输入保持不变。"
  )
  const label = screen.getByText("Markdown")
  fireEvent.click(label)
  const editor = screen.getByRole("textbox")
  editor.blur()
  editor.focus()
  fireEvent.keyDown(editor, { key: "ArrowLeft", shiftKey: true })
  fireEvent.keyDown(editor, { key: "a", metaKey: true })
  expect(screen.getAllByRole("listitem")).toHaveLength(2)
  expect(editor.textContent).not.toContain("**")
  expect(editor.textContent).not.toContain("- 粘贴")
  label.textContent = "文档"
  fireEvent.input(editor, { inputType: "insertText" })
  expect(screen.getByText("文档").tagName).toBe("STRONG")
  expect(screen.getByRole("textbox")).toBe(editor)
  expect(document.activeElement).toBe(editor)
  fireEvent.keyDown(editor, { key: "Enter", shiftKey: true })
  expect(submissions).toEqual([])
  fireEvent.keyDown(editor, { key: "Enter" })
  expect(submissions[0]).toContain("- 粘贴 **文档** 后直接显示渲染结果。")
  expect(submissions[0]).toContain("- 普通文本输入保持不变。")
})

test("pasted rich content cannot create interactive elements or fetch resources", async () => {
  const { paste } = await composer()
  paste(
    "![图](/image.png) [链接](https://example.com) <script>1</script>\n\n```js\nconst n = 1\n```"
  )
  expect(document.querySelector("form img, form a, form script")).toBeNull()
  expect(document.querySelector("pre code")?.textContent?.trim()).toBe(
    "const n = 1"
  )
})

test("edits retain Markdown blocks and link targets in the submitted draft", async () => {
  const { paste, submissions } = await composer()
  paste(
    [
      "## 任务",
      "",
      "> [资料](https://example.com) 和 `原文`",
      "",
      "1. *参考*",
      "2. ~~旧版~~",
      "",
      "| 项目 | 进度 |",
      "| --- | --- |",
      "| A | 30% |",
      "",
      "```js",
      "const answer = 1",
      "```",
    ].join("\n")
  )
  const editor = screen.getByRole("textbox")
  screen.getByText("30%").textContent = "40%"
  fireEvent.input(editor, { inputType: "insertText" })
  fireEvent.keyDown(editor, { key: "Enter" })
  expect(submissions[0]).toContain("## 任务")
  expect(submissions[0]).toContain("> [资料](https://example.com) 和 `原文`")
  expect(submissions[0]).toContain("1. *参考*\n2. ~~旧版~~")
  expect(submissions[0]).toContain(
    "| 项目 | 进度 |\n| --- | --- |\n| A | 40% |"
  )
  expect(submissions[0]).toContain("```js\nconst answer = 1\n```")
})

test("undo restores the pre-paste draft, and clearing returns focus to the input", async () => {
  const { input, paste } = await composer()
  fireEvent.change(input, { target: { value: "开头" } })
  paste("开头 **内容**")
  fireEvent.keyDown(screen.getByRole("textbox"), { key: "z", ctrlKey: true })
  expect(input.value).toBe("开头")
  expect(document.activeElement).toBe(input)
  paste("开头 **内容**")
  const editor = screen.getByRole("textbox")
  editor.textContent = ""
  fireEvent.input(editor, { inputType: "deleteContentBackward" })
  expect(input.value).toBe("")
  expect(document.activeElement).toBe(input)
})

test("rejects oversized edits without leaving unsent content on screen", async () => {
  const { input, paste } = await composer()
  paste("**已保存**")
  const editor = screen.getByRole("textbox")
  screen.getByText("已保存").textContent = "x".repeat(input.maxLength)
  fireEvent.input(editor, { inputType: "insertText" })
  expect(input.value).toBe("**已保存**")
  expect(screen.getByText("已保存").tagName).toBe("STRONG")
})
