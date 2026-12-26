/* @jsxImportSource react */
import { afterEach, describe, expect, test } from "bun:test"

import {
  AutomationStatusBadge,
  DispatchStatusBadge,
  ExecutionRunStatusBadge,
  WebhookSecretDialog,
  approvalModeLabelKey,
  automationStatusLabelKey,
  dispatchStatusLabelKey,
  executionStatusDotClass,
  formatExecutionDuration,
  formatScheduleSummary,
  runStatusMeta,
  toolCallStatusMeta,
  triggerSourceLabelKey,
  triggerTypeLabelKey,
} from "@/components/automations/automation-badges"
import { AutomationCard } from "@/components/automations/automation-card"
import { AutomationConfigPanel } from "@/components/automations/automation-config-panel"
import { AutomationDetailHeader } from "@/components/automations/automation-detail-header"
import { AutomationExecutionInspector } from "@/components/automations/automation-execution-inspector"
import {
  AutomationOutputView,
  collectEventUrls,
  extractExternalLinks,
  prepareAutomationMarkdown,
} from "@/components/automations/automation-output-view"
import type { TFunction } from "@/i18n"
import type { AgentRunEvent } from "@/lib/api/agents"
import type {
  Automation,
  AutomationArtifactLink,
  AutomationExecutionDetail,
} from "@/lib/api/automations"
import { LanguageProvider } from "@/contexts/language-provider"
import {
  cleanup,
  fireEvent,
  mockNextLink,
  renderPage,
  screen,
  within,
} from "./helpers/dom"

mockNextLink()

const identityT: TFunction = ((
  key: string,
  values?: Record<string, string | number>
) => {
  if (!values) return key
  return key.replace(/\{(\w+)\}/g, (_, k: string) =>
    String(values[k] ?? `{${k}}`)
  )
}) as TFunction

function makeAutomation(overrides: Partial<Automation> = {}): Automation {
  return {
    id: "auto-1",
    workspace_id: "ws-1",
    owner_user_id: "u-1",
    name: "Daily Digest",
    description: "Generates daily digest",
    target_app_id: "app-1",
    target_app_name: "Digest Agent",
    target_app_type: "agent",
    publication_version_id: "ver-1",
    workflow_version_id: null,
    target_version_number: 3,
    approval_mode: "ask_risky",
    trigger_type: "daily",
    trigger_config: { hour: 9, minute: 30, timezone: "Asia/Shanghai" },
    input_config: {
      mode: "text",
      text: "Summarize today",
      json_payload: {},
      webhook_input_path: null,
      webhook_prompt_template: null,
    },
    notification_config: {
      on_succeeded: true,
      on_failed: false,
      on_cancelled: true,
      on_awaiting_approval: false,
      on_awaiting_input: true,
    },
    webhook_hook_id: null,
    webhook_url: null,
    webhook_secret_hint: null,
    webhook_secret_updated_at: null,
    status: "active",
    config_revision: 1,
    next_run_at: "2026-11-25T01:30:00Z",
    last_triggered_at: "2026-11-24T01:30:00Z",
    missed_run_count: 1,
    has_active_execution: false,
    latest_execution: null,
    created_at: "2026-11-20T00:00:00Z",
    updated_at: "2026-11-24T01:30:00Z",
    ...overrides,
  }
}

function makeDetail(
  overrides: Partial<AutomationExecutionDetail> = {}
): AutomationExecutionDetail {
  return {
    id: "exec-1",
    automation_id: "auto-1",
    workspace_id: "ws-1",
    trigger_source: "schedule",
    dedup_key: "daily:1",
    config_revision: 1,
    scheduled_at: "2026-11-24T01:00:00Z",
    received_at: "2026-11-24T01:00:01Z",
    dispatched_at: "2026-11-24T01:00:02Z",
    dispatch_status: "dispatched",
    skip_reason: null,
    run_id: "run-1",
    run_status: "succeeded",
    missed_count_before: 0,
    created_at: "2026-11-24T01:00:01Z",
    updated_at: "2026-11-24T01:05:00Z",
    frozen_input: { goal: "Run report" },
    frozen_config: { target_version_number: 2 },
    workflow_nodes: [],
    agent_run: {
      id: "run-1",
      workspace_id: "ws-1",
      agent_id: "app-1",
      requested_by_user_id: "u-1",
      conversation_id: "conv-1",
      goal: "Run report",
      model_id: "m-1",
      model_name: "GPT-5",
      status: "succeeded" as const,
      plan: [],
      events: [],
      result: "All done.",
      model_usage: { total_tokens: 1250 },
      last_error: null,
      planned_at: null,
      started_at: "2026-11-24T01:00:03Z",
      finished_at: "2026-11-24T01:01:08Z",
      created_at: "2026-11-24T01:00:01Z",
      updated_at: "2026-11-24T01:01:08Z",
      trace_id: "trace-1",
    },
    workflow_run: null,
    tool_calls: [],
    artifacts: [],
    ...overrides,
  }
}

afterEach(() => {
  cleanup()
})

describe("automation-output-view pure helpers and editorial markdown", () => {
  test("collectEventUrls extracts URLs from strings, nested objects, arrays, circular graphs, and titles", () => {
    expect(collectEventUrls(undefined)).toEqual([])
    expect(collectEventUrls([])).toEqual([])

    const circular: Record<string, unknown> = {
      url: "https://example.com/a",
      name: "Named Fallback",
    }
    circular.self = circular

    const deep = {
      l1: {
        l2: {
          l3: {
            l4: {
              l5: {
                l6: { url: "https://too-deep.example.com/ignored" },
              },
            },
          },
        },
      },
    }

    const events: AgentRunEvent[] = [
      {
        type: "tool",
        turn: 1,
        call_id: "c1",
        tool_name: "web_search",
        tool_kind: "builtin",
        tool_label: "",
        server_name: "",
        status: "succeeded" as const,
        summary: "",
        input: {},
        output: [
          "See https://en.wikipedia.org/wiki/Foo_(bar)) and https://example.com/a.",
          { url: "https://example.com/a", title: "Preferred Title" },
          { url: "ftp://ignored.example.com/file" },
          { url: "not-a-url" },
          circular,
          { url: "https://www.github.com/acme/tool-kit", name: "Toolkit" },
          42,
          null,
          deep,
        ],
        duration_ms: 10,
      },
    ]

    const urls = collectEventUrls(events)
    expect(urls.map((u) => u.url)).toEqual([
      "https://en.wikipedia.org/wiki/Foo_(bar)",
      "https://example.com/a",
      "https://www.github.com/acme/tool-kit",
    ])
    expect(urls.find((u) => u.url === "https://example.com/a")?.title).toBe(
      "Preferred Title"
    )
    expect(
      urls.find((u) => u.url === "https://www.github.com/acme/tool-kit")?.title
    ).toBe("Toolkit")
    expect(
      urls.find((u) => u.url === "https://www.github.com/acme/tool-kit")
        ?.hostname
    ).toBe("github.com")
  })

  test("prepareAutomationMarkdown upgrades angle URLs, inline code, bare URLs, domain citations, and repo slugs while preserving fences", () => {
    expect(prepareAutomationMarkdown("")).toBe("")

    const events: AgentRunEvent[] = [
      {
        type: "tool",
        turn: 1,
        call_id: "c1",
        tool_name: "search",
        tool_kind: "builtin",
        tool_label: "",
        server_name: "",
        status: "succeeded" as const,
        summary: "",
        input: {},
        output: [
          { url: "https://docs.acme.io/guide" },
          { url: "https://gitlab.example.com/team-x/custom-repo" },
        ],
        duration_ms: 5,
      },
    ]

    const md = [
      "```ts",
      "const raw = 'https://in-fence.example.com/keep';",
      "```",
      "Angle: <https://angle.example.com/path_(1))> and bad <http://[bad>",
      "Inline: `https://inline.example.com/ok` and `http://[bad`",
      "Bare: https://bare.example.com/page), and bad http://[bad",
      "Domain known (docs.acme.io) and unknown (other.org)",
      "Bold slug: **acme/cool-lib** and **team-x/custom-repo**",
      "Code slug: `acme/cli_tool`",
      "- acme/list-app — great tool",
      "Acronym ignored: **HTTP/JSON** and **Foo/123**",
    ].join("\n")

    const prepared = prepareAutomationMarkdown(md, events)
    expect(prepared).toContain("const raw = 'https://in-fence.example.com/keep';")
    expect(prepared).toContain(
      "[https://angle.example.com/path_(1)](https://angle.example.com/path_(1))"
    )
    expect(prepared).toContain(
      "[https://inline.example.com/ok](https://inline.example.com/ok)"
    )
    expect(prepared).toContain(
      "[https://bare.example.com/page](https://bare.example.com/page))"
    )
    expect(prepared).toContain(
      "([docs.acme.io](https://docs.acme.io/guide))"
    )
    expect(prepared).toContain("(other.org)")
    expect(prepared).toContain(
      "[**acme/cool-lib**](https://github.com/acme/cool-lib)"
    )
    expect(prepared).toContain(
      "[**team-x/custom-repo**](https://gitlab.example.com/team-x/custom-repo)"
    )
    expect(prepared).toContain(
      "[`acme/cli_tool`](https://github.com/acme/cli_tool)"
    )
    expect(prepared).toContain(
      "- [acme/list-app](https://github.com/acme/list-app) — great tool"
    )
    expect(prepared).toContain("**HTTP/JSON**")
    expect(prepared).toContain("**Foo/123**")
  })

  test("extractExternalLinks deduplicates, upgrades labels, filters internal links, and formats root/github paths", () => {
    expect(extractExternalLinks("")).toEqual([])
    const md = [
      "[src](https://example.com/#nexaflow-source-1)",
      "[art](/api/v1/artifacts/1/content)",
      "[bad](http://[invalid)",
      "[https://example.com/](https://example.com/)",
      "[**Example Home**](https://example.com/)",
      "[https://github.com/org/repo/issues?q=1](https://github.com/org/repo/issues?q=1)",
      "[https://docs.site.dev/a/b/](https://docs.site.dev/a/b/)",
    ].join("\n")
    const links = extractExternalLinks(md)
    expect(links).toEqual([
      {
        url: "https://example.com/",
        label: "Example Home",
        hostname: "example.com",
        displayPath: "example.com",
      },
      {
        url: "https://github.com/org/repo/issues?q=1",
        label: "org/repo",
        hostname: "github.com",
        displayPath: "github.com/org/repo/issues?q=1",
      },
      {
        url: "https://docs.site.dev/a/b/",
        label: "docs.site.dev/a/b",
        hostname: "docs.site.dev",
        displayPath: "docs.site.dev/a/b",
      },
    ])
  })

  test("AutomationOutputView renders all editorial markdown elements, empty/active states, and artifact actions", () => {
    const richMarkdown = [
      "# Main Title",
      "## Section Heading",
      "### Sub Heading",
      "A paragraph with `inlineCode` and [External](https://example.com/doc) and [Artifact](/api/v1/artifacts/art-1/content).",
      "",
      "> A blockquote note.",
      "",
      "---",
      "",
      "- Bullet one",
      "",
      "1. First item",
      "2. Second item",
      "",
      "| Col A | Col B |",
      "| --- | --- |",
      "| Val 1 | Val 2 |",
    ].join("\n")

    const opened: string[] = []
    const downloaded: string[] = []
    const artSmall: AutomationArtifactLink = {
      artifact_id: "art-small",
      format: "txt",
      filename: "tiny.txt",
      media_type: "text/plain",
      download_url: "/api/v1/artifacts/art-small/content",
      expires_at: "2026-11-25T00:00:00Z",
      size_bytes: 512,
      relative_path: null,
    }
    const artLarge: AutomationArtifactLink = {
      artifact_id: "art-large",
      format: "pdf",
      filename: "big.pdf",
      media_type: "application/pdf",
      download_url: "/api/v1/artifacts/art-large/content",
      expires_at: "2026-11-25T00:00:00Z",
      size_bytes: 2 * 1024 * 1024 + 512 * 1024,
      relative_path: "out/big.pdf",
    }

    const fakePreview = {
      panelId: "preview-panel",
      selection: {
        artifact: {
          artifactId: "art-small",
          filename: "tiny.txt",
          downloadUrl: "/api/v1/artifacts/art-small/content",
          format: "txt" as const,
        },
        opener: null,
      },
      companionClassName: "hidden",
      open: (item: { artifactId?: string }) => {
        opened.push(item.artifactId ?? "")
      },
      close: () => undefined,
      updateSource: () => undefined,
      selectIndex: () => undefined,
      files: [],
      selectedIndex: -1,
    } as unknown as Parameters<typeof AutomationOutputView>[0]["preview"]

    const detailNoAgent = makeDetail({ agent_run: null })
    const { rerender } = renderPage(
      <AutomationOutputView
        detail={detailNoAgent}
        resultMarkdown={richMarkdown}
        isActive={false}
        needsAction={false}
        previewableEntries={[
          {
            artifact: artSmall,
            preview: {
              artifactId: "art-small",
              filename: "tiny.txt",
              downloadUrl: "/api/v1/artifacts/art-small/content",
              format: "txt",
            },
          },
          { artifact: artLarge, preview: null },
        ]}
        preview={fakePreview}
        downloadingArtifactId="art-large"
        onDownloadArtifact={(a) => downloaded.push(a.artifact_id)}
        t={identityT}
      />
    )

    expect(screen.getByRole("heading", { level: 1, name: "Main Title" })).toBeTruthy()
    expect(screen.getByRole("heading", { level: 2, name: "Section Heading" })).toBeTruthy()
    expect(screen.getByRole("heading", { level: 3, name: "Sub Heading" })).toBeTruthy()
    expect(screen.getByText("A blockquote note.")).toBeTruthy()
    expect(screen.getByText("First item")).toBeTruthy()
    expect(screen.getByText("Val 1")).toBeTruthy()
    expect(screen.getByText(/512 B/)).toBeTruthy()
    expect(screen.getByText(/2\.5 MB/)).toBeTruthy()

    const previewBtn = screen.getByRole("button", { name: "预览" })
    expect(previewBtn.getAttribute("aria-expanded")).toBe("true")
    expect(previewBtn.getAttribute("aria-controls")).toBe("preview-panel")
    fireEvent.click(previewBtn)
    expect(opened).toEqual(["art-small"])

    const downloadButtons = screen.getAllByRole("button", { name: "下载产物" })
    expect(downloadButtons[1]!.hasAttribute("disabled")).toBe(true)
    fireEvent.click(downloadButtons[0]!)
    expect(downloaded).toEqual(["art-small"])

    // Empty output when finished
    rerender(
      <LanguageProvider defaultLanguage="zh-Hans">
        <AutomationOutputView
          detail={detailNoAgent}
          resultMarkdown=""
          isActive={false}
          needsAction={false}
          previewableEntries={[]}
          preview={fakePreview}
          downloadingArtifactId={null}
          onDownloadArtifact={() => undefined}
          t={identityT}
        />
      </LanguageProvider>
    )
    expect(screen.getByText("无输出内容")).toBeTruthy()
  })
})

describe("automation-badges comprehensive coverage", () => {
  test("covers all label helpers, status meta, duration ranges, schedule summaries, and tool call statuses", () => {
    expect(triggerTypeLabelKey("once")).toBe("单次定时")
    expect(triggerTypeLabelKey("daily")).toBe("每天定时")
    expect(triggerTypeLabelKey("weekly")).toBe("每周定时")
    expect(triggerTypeLabelKey("webhook")).toBe("Webhook事件")

    expect(triggerSourceLabelKey("schedule")).toBe("定时触发")
    expect(triggerSourceLabelKey("webhook")).toBe("Webhook事件")
    expect(triggerSourceLabelKey("manual")).toBe("手动触发")

    expect(automationStatusLabelKey("active")).toBe("已启用")
    expect(automationStatusLabelKey("paused")).toBe("已暂停")
    expect(automationStatusLabelKey("completed")).toBe("已完成")

    expect(approvalModeLabelKey("always_ask")).toBe("请求批准")
    expect(approvalModeLabelKey("full_access")).toBe("完全访问")
    expect(approvalModeLabelKey("ask_risky")).toBe("按策略自动执行")

    expect(dispatchStatusLabelKey("queued")).toBe("待排队")
    expect(dispatchStatusLabelKey("pending_dispatch")).toBe("待派发")
    expect(dispatchStatusLabelKey("dispatched")).toBe("已派发")
    expect(dispatchStatusLabelKey("skipped")).toBe("已跳过")
    expect(dispatchStatusLabelKey("rejected")).toBe("已拒绝")

    expect(runStatusMeta(null).key).toBe("待排队")
    expect(runStatusMeta("succeeded_v2").key).toBe("已成功")
    expect(runStatusMeta("failed_v2").key).toBe("已失败")
    expect(runStatusMeta("cancelled_v2").key).toBe("已取消")
    expect(runStatusMeta("skipped").key).toBe("已跳过")
    expect(runStatusMeta("awaiting_child").key).toBe("等待子运行")
    expect(runStatusMeta("awaiting_approval_v2").key).toBe("待审批")
    expect(runStatusMeta("awaiting_input").key).toBe("等待填写表单")
    expect(runStatusMeta("queued").key).toBe("待排队")
    expect(runStatusMeta("running").key).toBe("运行中")

    expect(executionStatusDotClass("rejected", null)).toContain("bg-destructive")
    expect(executionStatusDotClass("skipped", null)).toContain("bg-muted-foreground")
    expect(executionStatusDotClass("queued", null)).toContain("animate-pulse")
    expect(executionStatusDotClass("pending_dispatch", null)).toContain("animate-pulse")
    expect(executionStatusDotClass("dispatched", null)).toContain("bg-sky-500")

    expect(formatExecutionDuration(null, null)).toBeNull()
    expect(formatExecutionDuration("bad", "2026-01-01T00:00:00Z")).toBeNull()
    expect(
      formatExecutionDuration("2026-01-01T00:00:10Z", "2026-01-01T00:00:05Z")
    ).toBeNull()
    expect(
      formatExecutionDuration("2026-01-01T00:00:00.000Z", "2026-01-01T00:00:00.450Z")
    ).toBe("450ms")
    expect(
      formatExecutionDuration("2026-01-01T00:00:00Z", "2026-01-01T00:00:12.500Z")
    ).toBe("12.5s")
    expect(
      formatExecutionDuration("2026-01-01T00:00:00Z", "2026-01-01T00:05:09Z")
    ).toBe("5m 09s")
    expect(
      formatExecutionDuration("2026-01-01T00:00:00Z", "2026-01-01T02:04:00Z")
    ).toBe("2h 04m")

    expect(
      formatScheduleSummary(
        { trigger_type: "daily", trigger_config: {} },
        "zh-CN",
        identityT
      )
    ).toBe("每天定时")
    expect(
      formatScheduleSummary(
        {
          trigger_type: "weekly",
          trigger_config: { weekdays: [1, 5, 99], hour: 8, minute: 5 },
        },
        "zh-CN",
        identityT
      )
    ).toBe("每周定时 · 周一 / 周五 · 08:05")
    expect(
      formatScheduleSummary(
        {
          trigger_type: "once",
          trigger_config: { run_at: "2026-11-25T01:00:00Z" },
        },
        "zh-CN",
        identityT
      )
    ).toContain("单次定时 · ")
    expect(
      formatScheduleSummary(
        { trigger_type: "once", trigger_config: {} },
        "zh-CN",
        identityT
      )
    ).toBe("单次定时")

    expect(toolCallStatusMeta("succeeded", identityT).label).toBe("已成功")
    expect(toolCallStatusMeta("failed", identityT).label).toBe("已失败")
    expect(toolCallStatusMeta("rejected", identityT).label).toBe("已拒绝")
    expect(toolCallStatusMeta("awaiting_approval", identityT).label).toBe("待审批")
    expect(toolCallStatusMeta("uncertain", identityT).label).toBe("工具执行结果不确定")
    expect(toolCallStatusMeta("approved", identityT).label).toBe("工具调用已批准")
    expect(toolCallStatusMeta("running", identityT).label).toBe("运行中")
    expect(toolCallStatusMeta("queued" as never, identityT).label).toBe("待排队")
  })

  test("renders DispatchStatusBadge, ExecutionRunStatusBadge, AutomationStatusBadge, and WebhookSecretDialog", () => {
    let closed = 0
    renderPage(
      <div>
        <AutomationStatusBadge status="completed" t={identityT} />
        <DispatchStatusBadge status="dispatched" t={identityT} />
        <DispatchStatusBadge status="rejected" t={identityT} />
        <DispatchStatusBadge status="skipped" t={identityT} />
        <DispatchStatusBadge status="queued" t={identityT} />
        <DispatchStatusBadge status="pending_dispatch" t={identityT} />
        <ExecutionRunStatusBadge
          runStatus={null}
          dispatchStatus="rejected"
          t={identityT}
        />
        <WebhookSecretDialog
          disclosure={{
            name: "Hook Only Secret",
            webhookUrl: null,
            secret: "whsec_only",
          }}
          onClose={() => {
            closed += 1
          }}
          t={identityT}
        />
      </div>
    )
    expect(screen.getByText("已派发")).toBeTruthy()
    expect(screen.getAllByText("已拒绝")).toHaveLength(2)
    expect(screen.getByText("已跳过")).toBeTruthy()
    expect(screen.getByText("待排队")).toBeTruthy()
    expect(screen.getByText("待派发")).toBeTruthy()
    expect(screen.getByText("whsec_only")).toBeTruthy()
    expect(screen.queryByText("Webhook URL")).toBeNull()

    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" })
    fireEvent.click(screen.getByRole("button", { name: "关闭" }))
    expect(closed).toBeGreaterThanOrEqual(1)
  })
})

describe("automation-config-panel, detail-header, and card edge states", () => {
  test("renders AutomationConfigPanel for workflow JSON input, missing dates/hints, and webhook without url", () => {
    const wfAuto = makeAutomation({
      description: "",
      target_app_type: "workflow",
      target_app_id: "wf-9",
      target_app_name: "ETL Flow",
      approval_mode: "full_access",
      trigger_type: "webhook",
      trigger_config: {},
      next_run_at: null,
      last_triggered_at: null,
      webhook_url: null,
      webhook_secret_hint: null,
      input_config: {
        mode: "json",
        text: "",
        json_payload: { env: "prod" },
        webhook_input_path: null,
        webhook_prompt_template: null,
      },
    })
    const { rerender } = renderPage(
      <AutomationConfigPanel
        automation={wfAuto}
        locale="zh-CN"
        isActionBusy={false}
        onEdit={() => undefined}
        onRotateSecret={() => undefined}
        t={identityT}
      />
    )
    expect(
      screen.getByRole("link", { name: /ETL Flow/ }).getAttribute("href")
    ).toBe("/workflow/wf-9")
    expect(screen.getByText("结构化JSON")).toBeTruthy()
    expect(screen.getByText(/"env": "prod"/)).toBeTruthy()
    expect(screen.getAllByText("未开启").length).toBeGreaterThanOrEqual(1)
    expect(screen.getByText("20")).toBeTruthy()
    expect(screen.queryByText("Webhook URL")).toBeNull()

    rerender(
      <LanguageProvider defaultLanguage="zh-Hans">
        <AutomationConfigPanel
          automation={makeAutomation({
            input_config: {
              mode: "text",
              text: "",
              json_payload: {},
              webhook_input_path: null,
              webhook_prompt_template: null,
            },
          })}
          locale="zh-CN"
          isActionBusy={false}
          onEdit={() => undefined}
          onRotateSecret={() => undefined}
          t={identityT}
        />
      </LanguageProvider>
    )
    expect(screen.getByText("文本输入")).toBeTruthy()
  })

  test("renders AutomationDetailHeader when automation is null, paused, or once-scheduled", () => {
    const { rerender } = renderPage(
      <AutomationDetailHeader
        automation={null}
        activeTab="executions"
        totalExecutions={0}
        needsActionCount={0}
        hasActiveExecution={false}
        locale="zh-CN"
        isBusy={false}
        onTabChange={() => undefined}
        onRefresh={() => undefined}
        onEdit={() => undefined}
        onDelete={() => undefined}
        onTogglePause={() => undefined}
        onExecuteNow={() => undefined}
        t={identityT}
      />
    )
    expect(screen.getByRole("heading", { name: "自动化详情" })).toBeTruthy()

    rerender(
      <LanguageProvider defaultLanguage="zh-Hans">
        <AutomationDetailHeader
          automation={makeAutomation({ status: "paused" })}
          activeTab="config"
          totalExecutions={3}
          needsActionCount={1}
          hasActiveExecution={false}
          locale="zh-CN"
          isBusy={false}
          onTabChange={() => undefined}
          onRefresh={() => undefined}
          onEdit={() => undefined}
          onDelete={() => undefined}
          onTogglePause={() => undefined}
          onExecuteNow={() => undefined}
          t={identityT}
        />
      </LanguageProvider>
    )
    expect(screen.getByRole("button", { name: "恢复运行" })).toBeTruthy()

    rerender(
      <LanguageProvider defaultLanguage="zh-Hans">
        <AutomationDetailHeader
          automation={makeAutomation({
            trigger_type: "once",
            trigger_config: { run_at: "2026-11-25T01:00:00Z" },
          })}
          activeTab="executions"
          totalExecutions={1}
          needsActionCount={0}
          hasActiveExecution={false}
          locale="zh-CN"
          isBusy={false}
          onTabChange={() => undefined}
          onRefresh={() => undefined}
          onEdit={() => undefined}
          onDelete={() => undefined}
          onTogglePause={() => undefined}
          onExecuteNow={() => undefined}
          t={identityT}
        />
      </LanguageProvider>
    )
    expect(screen.queryByText(/下次执行时间/)).toBeNull()
  })

  test("renders AutomationCard with no latest execution and completed status", () => {
    renderPage(
      <AutomationCard
        automation={makeAutomation({
          status: "completed",
          latest_execution: null,
        })}
        busy={false}
        deleteBusy={false}
        onExecute={() => undefined}
        onToggle={() => undefined}
        onEdit={() => undefined}
        onDelete={() => undefined}
      />
    )
    expect(screen.getByText("暂无执行记录")).toBeTruthy()
    expect(screen.queryByRole("button", { name: "暂停" })).toBeNull()
    expect(screen.queryByRole("button", { name: "恢复运行" })).toBeNull()
  })
})

describe("AutomationExecutionInspector process & workflow output branches", () => {
  test("resolves workflow outputs (result, answer, text, json object) and renders empty states & run errors", () => {
    const baseWf = {
      id: "wrun-1",
      conversation_id: "conv-1",
      workspace_id: "ws-1",
      agent_id: "app-1",
      requested_by_user_id: "u-1",
      status: "succeeded" as const,
      source: "published" as const,
      definition_revision: 1,
      version_number: 4,
      graph_hash: "h",
      inputs: {},
      outputs: {} as Record<string, unknown>,
      max_steps: 20,
      max_model_tokens: 4000,
      step_count: 1,
      token_usage: 500,
      last_error: "Workflow boom",
      trace_id: "t-1",
      started_at: "2026-11-24T01:00:00Z",
      finished_at: "2026-11-24T01:00:10Z",
      created_at: "2026-11-24T01:00:00Z",
      updated_at: "2026-11-24T01:00:10Z",
      pending_form: null,
    }

    const { rerender } = renderPage(
      <AutomationExecutionInspector
        automationId="auto-1"
        personal={false}
        detail={null}
        loading={true}
        locale="zh-CN"
        isActionBusy={false}
        resolvingCallId={null}
        isSubmittingForm={false}
        downloadingArtifactId={null}
        onCancelExecution={() => undefined}
        onToolApproval={() => undefined}
        onWorkflowFormSubmit={async () => undefined}
        onDownloadArtifact={() => undefined}
        t={identityT}
      />
    )
    expect(screen.getByText("正在加载")).toBeTruthy()

    const cases: Array<[Record<string, unknown>, string]> = [
      [{ result: "WF Result Text" }, "WF Result Text"],
      [{ answer: "WF Answer Text" }, "WF Answer Text"],
      [{ text: "WF Plain Text" }, "WF Plain Text"],
      [{ customKey: 123 }, '"customKey": 123'],
    ]

    for (const [outputs, expected] of cases) {
      rerender(
        <LanguageProvider defaultLanguage="zh-Hans">
          <AutomationExecutionInspector
            automationId="auto-1"
            personal={false}
            detail={makeDetail({
              agent_run: null,
              frozen_input: {},
              frozen_config: {},
              workflow_run: { ...baseWf, outputs },
            })}
            loading={false}
            locale="zh-CN"
            isActionBusy={false}
            resolvingCallId={null}
            isSubmittingForm={false}
            downloadingArtifactId={null}
            onCancelExecution={() => undefined}
            onToolApproval={() => undefined}
            onWorkflowFormSubmit={async () => undefined}
            onDownloadArtifact={() => undefined}
            t={identityT}
          />
        </LanguageProvider>
      )
      expect(screen.getByText(new RegExp(expected))).toBeTruthy()
      expect(screen.getByRole("alert").textContent).toBeTruthy()
    }

    // Switch to process tab with 0 workflow nodes -> "暂无节点执行记录" + workflow token_usage badge
    fireEvent.click(screen.getByRole("tab", { name: /执行过程/ }))
    expect(screen.getByText("暂无节点执行记录")).toBeTruthy()
    expect(screen.getByText("Tokens 500")).toBeTruthy()
  })

  test("renders pending_dispatch badge, cancel button, thought events, tool events with errors/outputs, and extra tool calls with workflow nodes", () => {
    let cancelClicks = 0
    const circularOut: Record<string, unknown> = {}
    circularOut.self = circularOut

    const detail = makeDetail({
      dispatch_status: "pending_dispatch",
      run_status: "running",
      frozen_config: {},
      workflow_nodes: [
        {
          id: "wn-1",
          node_id: "start",
          node_type: "start",
          node_title: "",
          status: "succeeded" as const,
          duration_ms: null,
        },
      ],
      agent_run: {
        ...makeDetail().agent_run!,
        status: "running",
        events: [
          {
            type: "thought",
            turn: 1,
            status: "running",
            summary: "",
            reasoning: "Thinking step 1",
          } as AgentRunEvent,
          {
            type: "thought",
            turn: 2,
            status: "failed",
            summary: "Thought failed",
            reasoning: "Reasoning failed",
          } as AgentRunEvent,
          {
            type: "thought",
            turn: 3,
            status: "succeeded" as const,
            summary: "Thought done",
            reasoning: "Reasoning done",
          } as AgentRunEvent,
          {
            type: "tool",
            turn: 1,
            call_id: "call-running",
            tool_name: "mcp_fetch",
            tool_kind: "mcp",
            tool_label: "",
            server_name: "DocsServer",
            status: "running",
            summary: "",
            input: { query: "test" },
            output: { ok: true },
            duration_ms: 45,
          },
          {
            type: "tool",
            turn: 2,
            call_id: "call-empty",
            tool_name: "noop",
            tool_kind: "builtin",
            tool_label: "",
            server_name: "",
            status: "succeeded" as const,
            summary: "",
            input: {},
            output: null,
            duration_ms: 0,
          },
          {
            type: "tool",
            turn: 3,
            call_id: "call-failed",
            tool_name: "bash",
            tool_kind: "builtin",
            tool_label: "",
            server_name: "",
            status: "failed",
            summary: "",
            input: { cmd: "exit 1" },
            output: circularOut,
            duration_ms: 0,
          },
          {
            type: "unknown_event",
            turn: 4,
            status: "succeeded" as const,
          } as unknown as AgentRunEvent,
        ],
      },
      tool_calls: [
        {
          call_id: "call-failed",
          turn: 2,
          tool_name: "bash",
          tool_kind: "builtin",
          server_name: "",
          arguments: { cmd: "exit 1" },
          status: "failed",
          approval_required: false,
          last_error: "Command failed",
          approved_at: null,
          started_at: null,
          finished_at: null,
        },
        {
          call_id: "extra-call",
          turn: 3,
          tool_name: "send_mail",
          tool_kind: "mcp",
          server_name: "MailMCP",
          arguments: {},
          status: "succeeded" as const,
          approval_required: false,
          last_error: null,
          approved_at: null,
          started_at: "2026-11-24T01:00:00Z",
          finished_at: "2026-11-24T01:00:02Z",
        },
      ],
      artifacts: [
        {
          artifact_id: "huge-art",
          format: "bin",
          filename: "huge.bin",
          media_type: "application/octet-stream",
          download_url: "/api/v1/artifacts/huge-art/content",
          expires_at: "2026-11-25T00:00:00Z",
          size_bytes: 99 * 1024 * 1024,
          relative_path: null,
        },
      ],
    })

    renderPage(
      <AutomationExecutionInspector
        automationId="auto-1"
        personal={false}
        detail={detail}
        loading={false}
        locale="zh-CN"
        isActionBusy={false}
        resolvingCallId={null}
        isSubmittingForm={false}
        downloadingArtifactId={null}
        onCancelExecution={() => {
          cancelClicks += 1
        }}
        onToolApproval={() => undefined}
        onWorkflowFormSubmit={async () => undefined}
        onDownloadArtifact={() => undefined}
        t={identityT}
      />
    )

    expect(screen.getByText("待派发")).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "取消运行" }))
    expect(cancelClicks).toBe(1)

    fireEvent.click(screen.getByRole("tab", { name: /执行过程/ }))
    expect(screen.getByText("GPT-5")).toBeTruthy()
    expect(screen.getByText(/^Tokens /)).toBeTruthy()
    expect(screen.getByText("思考过程")).toBeTruthy()
    expect(screen.getByText("Thought failed")).toBeTruthy()
    expect(screen.getByText("Thought done")).toBeTruthy()
    expect(screen.getByText("工具调用")).toBeTruthy()

    // Expand tool events to execute children render functions
    const toolButtons = within(screen.getByRole("tabpanel")).getAllByRole(
      "button"
    )
    for (const btn of toolButtons) {
      fireEvent.click(btn)
    }
    expect(screen.getByText(/错误信息/)).toBeTruthy()
    expect(screen.getByText(/"ok": true/)).toBeTruthy()
    expect(screen.getByText(/\[object Object\]/)).toBeTruthy()
  })
})
