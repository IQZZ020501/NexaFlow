/* @jsxImportSource react */
import { expect, test } from "bun:test"
import {
  CalendarDaysIcon,
  CalendarPlusIcon,
  Code2Icon,
  DatabaseIcon,
  FileCodeIcon,
  FilePlus2Icon,
  FileTextIcon,
  GlobeIcon,
  HistoryIcon,
  ImageIcon,
  ListIcon,
  ListTodoIcon,
  MailIcon,
  MessageCircleIcon,
  MessageSquareIcon,
  NetworkIcon,
  PackagePlusIcon,
  PauseIcon,
  PencilIcon,
  PlayIcon,
  PlugIcon,
  PuzzleIcon,
  SearchIcon,
  SquareTerminalIcon,
  TerminalIcon,
  ToggleRightIcon,
  Trash2Icon,
  VideoIcon,
  WrenchIcon,
} from "lucide-react"

import { KnowledgeIcon } from "../src/components/knowledge/knowledge-icon"
import { BuiltinToolIcon } from "../src/components/tools/builtin-tool-icon"
import { ProcessIcon } from "../src/components/tools/process-icon"

test("execution rows resolve built-in and namespaced actions to local symbols", async () => {
  const sheet = await Bun.file(
    new URL("../public/process-icons.svg", import.meta.url)
  ).text()
  for (const [functionName, toolKind, name] of [
    ["bash", "unknown", "terminal"],
    ["network_bash", "builtin", "terminal"],
    ["ask_user", "builtin", "question"],
    ["load_skill", "builtin", "wrench"],
    ["read_skill_file", "builtin", "book"],
    ["run_skill_script", "builtin", "code"],
    ["install_dependencies", "builtin", "cube"],
    ["read_conversation_history", "builtin", "history"],
    ["read_referenced_conversation", "builtin", "history"],
    ["create_artifact", "builtin", "file"],
    ["view_image", "builtin", "images"],
    ["generate_image", "builtin", "images"],
    ["activate_tools", "builtin", "tools"],
    ["spawn_agent", "builtin", "robot"],
    ["send_message", "builtin", "message"],
    ["followup_task", "builtin", "followup"],
    ["wait_agent", "builtin", "clock"],
    ["web_search", "builtin", "search"],
    ["mcp_fetch_url_1234", "mcp", "globe"],
    ["custom_tool", "mcp", "mcp"],
  ]) {
    const icon = BuiltinToolIcon({ functionName, toolKind, inProcess: true })
    expect(icon.type).toBe(ProcessIcon)
    expect(icon.props.name).toBe(name)
    expect(sheet).toContain(`<symbol id="${name}"`)
  }
})

test("process icons preserve service identities and non-agent messages", () => {
  const icon = (functionName: string, toolKind: string) =>
    BuiltinToolIcon({ inProcess: true, functionName, toolKind })
  expect(icon("github_search", "unknown").props.src).toBe(
    "/integration-icons/github.svg"
  )
  expect(icon("search", "knowledge").type).toBe(KnowledgeIcon)
  expect(icon("send_message", "mcp").type).toBe(MessageSquareIcon)
  expect(icon("custom_tool", "unknown").type).toBe(WrenchIcon)
})

test("uses the matching file icon for each built-in file Skill", () => {
  const icons = {
    documents_skill: "/skill-icons/docx.png",
    pdf_skill: "/skill-icons/pdf.png",
    pptx_skill: "/skill-icons/pptx.png",
    spreadsheets_skill: "/skill-icons/excel.png",
  }

  for (const [functionName, src] of Object.entries(icons)) {
    const icon = BuiltinToolIcon({ functionName })
    expect(icon.type).toBe("img")
    expect(icon.props.src).toBe(src)
  }
})

test("uses an image icon for the image generation Tool", () => {
  const icon = BuiltinToolIcon({ functionName: "generate_image" })
  expect(icon.type).toBe(ImageIcon)
})

test("uses the integration logo before generic operation icons in tool events", () => {
  const examples = {
    github_list_repos: "/integration-icons/github.svg",
    feishu_read_api: "/feishu.svg",
    dida_list_tasks: "/integration-icons/dida.png",
    tencent_meeting_create_meeting: "/integration-icons/tencent-meeting.png",
    notion_search: "/integration-icons/notion.svg",
  }
  for (const [functionName, src] of Object.entries(examples)) {
    const icon = BuiltinToolIcon({ functionName, toolKind: "integration" })
    expect(icon.type).toBe("img")
    expect(icon.props.src).toBe(src)
  }
})

test("recognizes a preparing integration call without rebranding MCP tools", () => {
  const functionName = `feishu_send_message_${"a".repeat(32)}`
  expect(BuiltinToolIcon({ functionName, toolKind: "unknown" }).props.src).toBe(
    "/feishu.svg"
  )
  expect(BuiltinToolIcon({ functionName, toolKind: "mcp" }).type).toBe(
    MessageSquareIcon
  )
})

test("uses only known provider logos for connection requests", () => {
  const functionName = "connect_integration"
  expect(BuiltinToolIcon({ functionName, provider: "github" }).props.src).toBe(
    "/integration-icons/github.svg"
  )
  expect(BuiltinToolIcon({ functionName, provider: "other" }).type).toBe(
    PlugIcon
  )
  expect(
    BuiltinToolIcon({ functionName: "ask_user", provider: "github" }).type
  ).toBe(MessageCircleIcon)
})

test("recognizes search operations across MCP namespaces and naming styles", () => {
  for (const functionName of [
    "tavily_search",
    "mcp_tavily_search_a1b2c3d4",
    "web.search",
    "searchWeb",
    "dida_search_tasks_a1b2c3d4",
    "find_files",
  ]) {
    expect(BuiltinToolIcon({ functionName }).type).toBe(SearchIcon)
  }
})

test("uses a book for knowledge retrieval even with a custom search name", () => {
  expect(BuiltinToolIcon({ functionName: "search_knowledge" }).type).toBe(
    KnowledgeIcon
  )
  expect(BuiltinToolIcon({ functionName: "knowledge_retrieval" }).type).toBe(
    KnowledgeIcon
  )
  expect(
    BuiltinToolIcon({ functionName: "custom_search", toolKind: "knowledge" })
      .type
  ).toBe(KnowledgeIcon)
})

test("distinguishes other existing execution, file, Skill and integration operations", () => {
  const examples = [
    ["activate_tools", ToggleRightIcon],
    ["read_conversation_history", HistoryIcon],
    ["read_referenced_conversation", HistoryIcon],
    ["ask_user", MessageCircleIcon],
    ["connect_integration", PlugIcon],
    ["view_image", ImageIcon],
    ["bash", TerminalIcon],
    ["network_bash", SquareTerminalIcon],
    ["install_dependencies", PackagePlusIcon],
    ["create_automation", CalendarPlusIcon],
    ["list_automations", ListIcon],
    ["update_automation", PencilIcon],
    ["pause_automation", PauseIcon],
    ["resume_automation", PlayIcon],
    ["delete_automation", Trash2Icon],
    ["tavily_extract", GlobeIcon],
    ["mcp_fetch_page_a1b2c3d4", GlobeIcon],
    ["create_artifact", FilePlus2Icon],
    ["load_skill", PuzzleIcon],
    ["read_skill_file", FileCodeIcon],
    ["run_skill_script", Code2Icon],
    ["install_skill_dependencies", PackagePlusIcon],
    ["read_tool_result", FileTextIcon],
    ["execute_sql", DatabaseIcon],
    ["feishu_send_message", MessageSquareIcon],
    ["dida_list_tasks", ListTodoIcon],
    ["dida_query_calendar_events", CalendarDaysIcon],
    ["tencent_meeting_create_meeting", VideoIcon],
    ["get_email", MailIcon],
  ] as const
  for (const [functionName, expected] of examples) {
    const icon = BuiltinToolIcon({ functionName, className: "size-3.5" })
    expect(icon.type).toBe(expected)
    expect(icon.props.className).toBe("size-3.5")
  }
})

test("keeps unknown tools and unrelated substrings on the configured fallback", () => {
  for (const functionName of [
    undefined,
    null,
    "custom_tool",
    "research",
    "prefetching",
  ]) {
    expect(BuiltinToolIcon({ functionName }).type).toBe(WrenchIcon)
    expect(BuiltinToolIcon({ functionName, fallback: NetworkIcon }).type).toBe(
      NetworkIcon
    )
  }
})
