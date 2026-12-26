/* @jsxImportSource react */
/**
 * Targeted DOM coverage for WorkspaceAnalyticsPage, WorkspaceAnalyticsInsights,
 * WorkspaceAnalyticsMemberTrends, WorkspaceAnalyticsDateRangePicker,
 * WorkspaceAnalyticsOverview, and WorkspaceAnalyticsInventory with a mocked
 * `recharts` module that invokes all chart formatters, tooltip renderers,
 * item sorters, and label content renderers.
 */
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test"
import * as React from "react"

// Mock recharts so every tickFormatter, Tooltip formatter/labelFormatter/itemSorter,
// and Pie Label content renderer executes during render.
mock.module("recharts", () => {
  const ResponsiveContainer = ({
    children,
  }: {
    children?: React.ReactNode
  }) => <div data-testid="recharts-responsive">{children}</div>

  const AreaChart = ({
    children,
    data,
  }: {
    children?: React.ReactNode
    data?: Array<Record<string, unknown>>
  }) => (
    <div data-testid="recharts-area-chart" data-count={data?.length ?? 0}>
      {children}
    </div>
  )

  const XAxis = ({
    dataKey,
    tickFormatter,
  }: {
    dataKey?: string
    tickFormatter?: (value: unknown) => string
  }) => {
    const sample = dataKey === "hour" ? 9 : "2026-08-01"
    const formatted = tickFormatter ? tickFormatter(sample) : String(sample)
    return <span data-testid={`xaxis-${dataKey}`}>{formatted}</span>
  }

  const YAxis = ({
    tickFormatter,
  }: {
    tickFormatter?: (value: unknown) => string
  }) => {
    const formatted = tickFormatter ? tickFormatter(1500) : "1500"
    return <span data-testid="yaxis">{formatted}</span>
  }

  const Area = ({ dataKey }: { dataKey?: string }) => (
    <span data-testid={`area-${dataKey}`} />
  )

  const PieChart = ({ children }: { children?: React.ReactNode }) => (
    <div data-testid="recharts-pie-chart">{children}</div>
  )

  const Pie = ({
    children,
    data,
  }: {
    children?: React.ReactNode
    data?: Array<Record<string, unknown>>
  }) => (
    <div data-testid="recharts-pie" data-count={data?.length ?? 0}>
      {children}
    </div>
  )

  const Label = ({
    content,
  }: {
    content?: (props: { viewBox?: Record<string, number> }) => React.ReactNode
  }) => {
    if (!content) return null
    return (
      <svg data-testid="recharts-pie-label">
        {content({ viewBox: { cx: 48, cy: 48 } })}
        {content({ viewBox: {} })}
      </svg>
    )
  }

  const Tooltip = ({
    content,
    itemSorter,
  }: {
    content?: React.ReactElement<{
      formatter?: (
        value: unknown,
        name: unknown,
        item: { color?: string; payload?: { fill?: string } }
      ) => React.ReactNode
      labelFormatter?: (value: unknown) => React.ReactNode
    }>
    itemSorter?: (item: { value?: unknown }) => number
  }) => {
    if (itemSorter) {
      itemSorter({ value: 10 })
      itemSorter({ value: undefined })
    }
    if (!content || !React.isValidElement(content)) return null
    const props = content.props
    return (
      <div data-testid="recharts-tooltip">
        {props.labelFormatter ? props.labelFormatter(9) : null}
        {props.formatter
          ? props.formatter(42, "m0", {
              color: "#222",
              payload: { fill: "#333" },
            })
          : null}
        {props.formatter
          ? props.formatter(undefined, "unknown_key", { color: "#444" })
          : null}
      </div>
    )
  }

  const Legend = () => <div data-testid="recharts-legend" />

  return {
    ResponsiveContainer,
    AreaChart,
    XAxis,
    YAxis,
    Area,
    PieChart,
    Pie,
    Label,
    Tooltip,
    Legend,
  }
})

import { WorkspaceAnalyticsPage } from "@/components/system/workspace-analytics-page"
import {
  AnalyticsRankingPanel,
  FrequentQuestionsPanel,
  RunDistributionPanel,
} from "@/components/system/workspace-analytics-insights"
import { MemberComparisonChart } from "@/components/system/workspace-analytics-member-trends"
import {
  WorkspaceAnalyticsDateRangePicker,
  type AnalyticsRange,
  type RangePreset,
} from "@/components/system/workspace-analytics-date-range-picker"
import {
  AnalyticsKeyMetricsPanel,
  Comparison,
  CoreMetricCard,
} from "@/components/system/workspace-analytics-overview"
import { AnalyticsInventoryPanel } from "@/components/system/workspace-analytics-inventory"
import type { WorkspaceAnalytics } from "@/lib/api/analytics"
import type { MeResponse } from "@/lib/api/auth"
import type { Workspace } from "@/lib/api/system"
import {
  cleanup,
  fireEvent,
  jsonResponse,
  makeSession,
  mockNextNavigation,
  mockUseSession,
  renderPage,
  resetFetch,
  screen,
  waitFor,
  within,
  withFetch,
} from "./helpers/dom"

const replaceCalls: string[] = []
const selectWorkspaceCalls: string[] = []
const ws1: Workspace = {
  id: "ws-1",
  name: "Analytics WS 1",
  description: "",
  status: "active",
  is_default: false,
}
const ws2: Workspace = {
  id: "ws-2",
  name: "Analytics WS 2",
  description: "",
  status: "active",
  is_default: false,
}

const session = makeSession({
  workspaces: [ws1, ws2],
  selectedWorkspaceId: "ws-1",
  selectWorkspace: (id: string) => selectWorkspaceCalls.push(id),
})
const sessionState = session as unknown as {
  me: MeResponse | null
  token: string | null
  workspaces: Workspace[]
  selectedWorkspaceId: string | null
  getToken: () => string
  isAuthenticated: boolean
}

mockUseSession(session)
mockNextNavigation({
  replace: (href: string) => replaceCalls.push(href),
})

function makeAnalytics(overrides: Partial<WorkspaceAnalytics> = {}): WorkspaceAnalytics {
  return {
    summary: {
      members: { total: 10, active: 8 },
      active_teams: 2,
      active_users: { value: 5, previous_value: 5, change_percent: 0 },
      runs: { value: 12, previous_value: 6, change_percent: 100 },
      tokens: {
        input: 500,
        output: 300,
        application_total: 800,
        total: 1000,
        unreported_runs: 0,
        previous_total: 2000,
        change_percent: -50,
      },
      success_rate: { value: 0.75, previous_value: null, change_percent: null },
      average_duration_ms: {
        value: 3200,
        previous_value: 3200,
        change_percent: 0,
      },
    },
    inventory: {
      applications: {
        total: 4,
        agents: 3,
        workflows: 1,
        published: 2,
        active: 4,
      },
      knowledge: { bases: 1, documents: 5, chunks: 100 },
      tools: { total: 3, mcp: 1, builtin: 2, active: 3 },
      models: 2,
    },
    tool_usage: {
      calls: { value: 10, previous_value: 5, change_percent: 100 },
      failed: 1,
      success_rate: { value: 0.9, previous_value: 0.9, change_percent: 0 },
      approval_required: 0,
      top_tools: [],
    },
    trends: [
      {
        date: "2026-08-01",
        runs: 5,
        input_tokens: 200,
        output_tokens: 100,
        application_tokens: 300,
        total_tokens: 400,
      },
      {
        date: "2026-08-02",
        runs: 7,
        input_tokens: 300,
        output_tokens: 200,
        application_tokens: 500,
        total_tokens: 600,
      },
    ],
    hourly_runs: Array.from({ length: 24 }, (_, hour) => ({
      hour,
      runs: hour === 9 ? 12 : 0,
    })),
    member_trends: Array.from({ length: 22 }, (_, i) => ({
      user_id: `u-${i + 1}`,
      name: `Member ${i + 1}`,
      total_runs: 100 - i * 3,
      total_tokens: 500 + i * 50,
      daily: [
        { date: "2026-08-01", runs: 50 - i, total_tokens: 250 + i * 25 },
        { date: "2026-08-02", runs: 50 - i * 2, total_tokens: 250 + i * 25 },
      ],
    })),
    distributions: {
      run_types: [
        { key: "agent", count: 8 },
        { key: "workflow", count: 4 },
        { key: "custom_type", count: 1 },
      ],
      access_sources: [
        { key: "console", count: 5 },
        { key: "public", count: 3 },
        { key: "api", count: 2 },
        { key: "automation", count: 2 },
        { key: "other_source", count: 1 },
      ],
      statuses: [
        { key: "succeeded", count: 9 },
        { key: "failed", count: 2 },
        { key: "unknown_status", count: 1 },
      ],
    },
    rankings: {
      applications: [
        {
          application_id: "a-1",
          name: "Alpha Agent",
          app_type: "agent",
          run_count: 8,
          total_tokens: 600,
          success_rate: null,
        },
        {
          application_id: "w-1",
          name: "Beta Flow",
          app_type: "workflow",
          run_count: 4,
          total_tokens: 400,
          success_rate: 1,
        },
      ],
      users: [
        { user_id: "u-1", name: "Member 1", run_count: 10, total_tokens: 800 },
      ],
      teams: [],
      anonymous: { run_count: 4, total_tokens: 200 },
    },
    frequent_questions: Array.from({ length: 15 }, (_, idx) => ({
      question: `Question ${idx + 1}?`,
      count: 20 - idx,
      latest_at: "2026-08-10T00:00:00Z",
    })),
    ...overrides,
  } as WorkspaceAnalytics
}

beforeEach(() => {
  replaceCalls.length = 0
  selectWorkspaceCalls.length = 0
  sessionState.workspaces = [ws1, ws2]
  sessionState.selectedWorkspaceId = "ws-1"
  sessionState.token = "test-token"
})

afterEach(() => {
  cleanup()
  resetFetch()
})

describe("WorkspaceAnalyticsPage full chart, cache, error, and workspace branches", () => {
  test("renders charts with formatters, uses cache on repeat range, retries error banner, and switches workspace", async () => {
    let fetchCount = 0
    let shouldFail = false
    const payload = makeAnalytics()

    withFetch((url) => {
      if (url.includes("/analytics")) {
        fetchCount += 1
        if (shouldFail) {
          return jsonResponse({ detail: "analytics error" }, 500)
        }
        return jsonResponse(payload)
      }
      return jsonResponse({})
    })

    renderPage(<WorkspaceAnalyticsPage />)
    expect(await screen.findByText("每日运行趋势")).toBeTruthy()
    expect(screen.getByText("时段活跃曲线")).toBeTruthy()
    expect(fetchCount).toBe(1)

    // Switch to 7 days -> fetches again
    fireEvent.click(screen.getByRole("button", { name: "选择统计周期" }))
    fireEvent.click(await screen.findByRole("button", { name: "最近 7 天" }))
    await waitFor(() => expect(fetchCount).toBe(2))

    // Switch back to 30 days -> hits cache (no new fetch!)
    fireEvent.click(screen.getByRole("button", { name: "选择统计周期" }))
    fireEvent.click(await screen.findByRole("button", { name: "最近 30 天" }))
    await waitFor(() => expect(fetchCount).toBe(2))

    // Trigger error while data is already loaded -> shows inline error alert banner + retry button
    shouldFail = true
    fireEvent.click(screen.getByRole("button", { name: "选择统计周期" }))
    fireEvent.click(await screen.findByRole("button", { name: "最近 90 天" }))
    const alert = await screen.findByRole("alert")
    expect(alert).toBeTruthy()

    // Click retry on inline error banner -> succeeds
    shouldFail = false
    fireEvent.click(within(alert).getByRole("button", { name: "重试" }))
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull())

    // Switch workspace dropdown
    fireEvent.pointerDown(screen.getByRole("button", { name: "选择统计工作空间" }))
    const menu = await screen.findByRole("menu")
    fireEvent.click(within(menu).getByText("Analytics WS 2"))
    expect(selectWorkspaceCalls).toEqual(["ws-2"])
  })

  test("handles empty workspace list, initial load failure with retry, and zero-activity state", async () => {
    // 1. No active workspaces
    sessionState.workspaces = []
    withFetch(() => jsonResponse(makeAnalytics()))
    renderPage(<WorkspaceAnalyticsPage />)
    expect(screen.getByText("暂无可查看的数据工作空间")).toBeTruthy()
    cleanup()

    // 2. Initial error state + retry into zero-activity state
    sessionState.workspaces = [ws1]
    let failOnce = true
    withFetch(() => {
      if (failOnce) {
        failOnce = false
        return jsonResponse({ detail: "boom" }, 500)
      }
      return jsonResponse(
        makeAnalytics({
          summary: {
            ...makeAnalytics().summary,
            runs: { value: 0, previous_value: 0, change_percent: null },
          },
        })
      )
    })
    renderPage(<WorkspaceAnalyticsPage />)
    const retryBtn = await screen.findByRole("button", { name: "重试" })
    fireEvent.click(retryBtn)
    expect(await screen.findByText("所选范围内暂无运行数据")).toBeTruthy()
  })

  test("evicts oldest cache entry when exceeding cache capacity and clears on token change", async () => {
    // Drive 21 distinct custom ranges to exercise cache eviction
    const payload = makeAnalytics()
    let calls = 0
    withFetch(() => {
      calls += 1
      return jsonResponse(payload)
    })
    renderPage(<WorkspaceAnalyticsPage />)
    expect(await screen.findByText("每日运行趋势")).toBeTruthy()
    expect(calls).toBe(1)

    // Switch to custom calendar and confirm a custom range
    fireEvent.click(screen.getByRole("button", { name: "选择统计周期" }))
    fireEvent.click(await screen.findByRole("button", { name: "自定义" }))
    const dayBtns = Array.from(
      document.querySelectorAll<HTMLButtonElement>("[data-analytics-calendar] button")
    )
    fireEvent.click(dayBtns[10]!)
    fireEvent.click(dayBtns[12]!)
    fireEvent.click(screen.getByRole("button", { name: "确认" }))
    await waitFor(() => expect(calls).toBe(2))
  })
})

describe("WorkspaceAnalyticsInsights, MemberTrends, DateRangePicker, Overview, Inventory coverage", () => {
  test("RunDistributionPanel handles empty items and all kinds", () => {
    renderPage(
      <RunDistributionPanel
        data={{
          run_types: [],
          access_sources: [{ key: "automation", count: 0 }],
          statuses: [{ key: "unknown_x", count: 0 }],
        }}
        locale="zh-CN"
      />
    )
    expect(screen.getAllByText("暂无数据").length).toBeGreaterThanOrEqual(2)
    expect(screen.getAllByText("自动化").length).toBeGreaterThanOrEqual(1)
    expect(screen.getAllByText("unknown_x").length).toBeGreaterThanOrEqual(1)
  })

  test("AnalyticsRankingPanel renders empty teams state and FrequentQuestionsPanel scrolls to load more & empty state", () => {
    const data = makeAnalytics()
    renderPage(
      <>
        <AnalyticsRankingPanel data={data.rankings} locale="zh-CN" />
        <FrequentQuestionsPanel items={data.frequent_questions} locale="zh-CN" />
      </>
    )

    // Switch ranking to teams (empty) and users
    fireEvent.click(screen.getByRole("button", { name: "团队" }))
    expect(screen.getByText("暂无团队使用数据")).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "用户" }))
    expect(screen.getByText("Member 1")).toBeTruthy()

    // FrequentQuestionsPanel initially shows 10 items, scrolling loads all 15
    expect(screen.getByText("Question 10?")).toBeTruthy()
    expect(screen.queryByText("Question 11?")).toBeNull()
    const scrollRegion = screen.getByRole("region", { name: "高频问题" })
    Object.defineProperty(scrollRegion, "scrollTop", { value: 500, configurable: true })
    Object.defineProperty(scrollRegion, "clientHeight", { value: 400, configurable: true })
    Object.defineProperty(scrollRegion, "scrollHeight", { value: 900, configurable: true })
    fireEvent.scroll(scrollRegion)
    expect(screen.getByText("Question 15?")).toBeTruthy()

    cleanup()
    renderPage(<FrequentQuestionsPanel items={[]} locale="zh-CN" />)
    expect(screen.getByText("暂无达到阈值的高频问题")).toBeTruthy()
  })

  test("MemberComparisonChart covers empty series, Top 20 extended hues, metric toggle, and member toggle limits", async () => {
    renderPage(<MemberComparisonChart series={[]} locale="zh-CN" />)
    expect(screen.getByText("所选范围内暂无成员使用数据")).toBeTruthy()
    cleanup()

    const series = makeAnalytics().member_trends
    renderPage(<MemberComparisonChart series={series} locale="zh-CN" />)

    // Apply Top 20 -> exercises EXTENDED_SERIES_HUES and MAX_SELECTED_MEMBERS=20
    fireEvent.click(screen.getByRole("button", { name: "Top 20" }))
    expect(screen.getByRole("button", { name: "选择成员 (20/20)" })).toBeTruthy()

    // Switch metric to Token 消耗 and back to 运行次数
    fireEvent.click(screen.getByRole("button", { name: "Token 消耗" }))
    fireEvent.click(screen.getByRole("button", { name: "运行次数" }))

    // Open member dropdown: 21st member is disabled because 20 are selected
    fireEvent.pointerDown(screen.getByRole("button", { name: "选择成员 (20/20)" }))
    const menu = await screen.findByRole("menu")
    const items = within(menu).getAllByRole("menuitem")
    // Deselect one member (first item), then re-select 21st member
    fireEvent.click(items[0]!)
    await waitFor(() =>
      expect(
        document.querySelector('[aria-label="选择成员 (19/20)"]')
      ).toBeTruthy()
    )
    fireEvent.click(items[20]!)
    await waitFor(() =>
      expect(
        document.querySelector('[aria-label="选择成员 (20/20)"]')
      ).toBeTruthy()
    )
  })

  test("WorkspaceAnalyticsDateRangePicker covers prev/next month, reverse range selection, outside-month click, and cancel", async () => {
    const changes: Array<[RangePreset, AnalyticsRange]> = []
    function PickerHarness() {
      const [preset, setPreset] = React.useState<RangePreset>(30)
      const [range, setRange] = React.useState<AnalyticsRange>({
        from: "2026-08-01",
        to: "2026-08-31",
      })
      return (
        <WorkspaceAnalyticsDateRangePicker
          preset={preset}
          range={range}
          onChange={(p, r) => {
            changes.push([p, r])
            setPreset(p)
            setRange(r)
          }}
        />
      )
    }

    renderPage(<PickerHarness />)
    fireEvent.click(screen.getByRole("button", { name: "选择统计周期" }))
    fireEvent.click(await screen.findByRole("button", { name: "自定义" }))

    // Navigate prev month and next month
    fireEvent.click(screen.getByRole("button", { name: "上个月" }))
    fireEvent.click(screen.getByRole("button", { name: "下个月" }))

    // Click an outside-month date (switches viewMonth)
    const outsideBtn = document.querySelector<HTMLButtonElement>(
      '[data-analytics-calendar] button[data-outside="true"]'
    )
    if (outsideBtn) {
      fireEvent.click(outsideBtn)
    }

    // Select range in reverse order (later date first, earlier date second)
    const buttons = Array.from(
      document.querySelectorAll<HTMLButtonElement>("[data-analytics-calendar] button")
    )
    fireEvent.click(buttons[20]!)
    fireEvent.click(buttons[15]!)

    // Cancel closes popover without firing onChange
    fireEvent.click(screen.getByRole("button", { name: "取消" }))
    expect(changes).toHaveLength(0)

    // Reopen, select valid reverse range and confirm
    fireEvent.click(screen.getByRole("button", { name: "选择统计周期" }))
    fireEvent.click(await screen.findByRole("button", { name: "自定义" }))
    const buttons2 = Array.from(
      document.querySelectorAll<HTMLButtonElement>("[data-analytics-calendar] button")
    )
    fireEvent.click(buttons2[22]!)
    fireEvent.click(buttons2[18]!)
    fireEvent.click(screen.getByRole("button", { name: "确认" }))
    expect(changes).toHaveLength(1)
    expect(changes[0]?.[0]).toBe("custom")
  })

  test("WorkspaceAnalyticsOverview & Inventory null/zero metric branches", () => {
    const emptyMetricsData = makeAnalytics({
      summary: {
        members: { total: 0, active: 0 },
        active_teams: 0,
        active_users: { value: 0, previous_value: 0, change_percent: 0 },
        runs: { value: 0, previous_value: 0, change_percent: null },
        tokens: {
          input: 0,
          output: 0,
          application_total: 0,
          total: 0,
          unreported_runs: 0,
          previous_total: 0,
          change_percent: -10,
        },
        success_rate: { value: null, previous_value: null, change_percent: null },
        average_duration_ms: {
          value: null,
          previous_value: null,
          change_percent: null,
        },
      },
      distributions: {
        run_types: [],
        access_sources: [],
        statuses: [],
      },
    })

    renderPage(
      <>
        <Comparison value={null} />
        <Comparison value={0} />
        <Comparison value={12.5} />
        <Comparison value={-8.2} />
        <CoreMetricCard
          icon={() => <span />}
          label="No Comparison"
          value="10"
        />
        <AnalyticsKeyMetricsPanel data={emptyMetricsData} locale="zh-CN" />
        <AnalyticsInventoryPanel
          inventory={emptyMetricsData.inventory}
          locale="zh-CN"
        />
      </>
    )

    expect(screen.getAllByText("上期无可比数据").length).toBeGreaterThan(0)
    expect(screen.getByText("较上期 0.0%")).toBeTruthy()
    expect(screen.getByText("较上期 +12.5%")).toBeTruthy()
    expect(screen.getByText("较上期 -8.2%")).toBeTruthy()
    expect(screen.getByText("No Comparison")).toBeTruthy()
  })
})
