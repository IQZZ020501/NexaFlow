/* @jsxImportSource react */
import { afterEach, describe, expect, test } from "bun:test"

import { AuditPanel } from "@/components/system/panels/audit-panel"
import type { AuditLog } from "@/lib/api/system"
import { cleanup, fireEvent, renderPage, screen, within } from "./helpers/dom"

afterEach(cleanup)

const auditLog: AuditLog = {
  id: "audit-1",
  actor_user_id: "user-1",
  actor_username: "admin",
  actor_name: "Admin",
  workspace_id: "workspace-1",
  action: "workspace.create",
  resource_type: "workspace",
  resource_id: "workspace-2",
  resource_name: "Workspace 2",
  details: { email: "admin@example.com", is_active: true },
  created_at: "2026-08-19T00:00:00Z",
}

describe("AuditPanel", () => {
  test("uses one focusable fluid-width scroll region without forced horizontal overflow", () => {
    renderPage(
      <AuditPanel auditLogs={[auditLog]} isAuditLoading={false} locale="en-US" />
    )

    const scrollRegion = screen.getByRole("region", { name: "审计日志" })
    expect(scrollRegion.getAttribute("tabindex")).toBe("0")
    expect(scrollRegion.className).toContain("overflow-auto")
    expect(scrollRegion.className).toContain("lg:flex-1")

    const table = screen.getByRole("table", { name: "审计日志" })
    expect(table.className).toContain("w-full")
    expect(table.className).not.toContain("min-w-[1700px]")
    expect(table.className).not.toContain("w-max")
  })

  test("expands and collapses structured audit details inline", () => {
    renderPage(
      <AuditPanel
        auditLogs={[
          auditLog,
          {
            ...auditLog,
            id: "audit-2",
            action: "workspace.delete",
            resource_name: "Old Workspace",
            details: {},
          },
        ]}
        isAuditLoading={false}
        locale="en-US"
      />
    )

    const rows = screen.getAllByRole("row")
    expect(rows).toHaveLength(2)
    expect(within(rows[1]).getByText("删除工作空间").className).toContain(
      "text-destructive"
    )

    const toggle = within(rows[0]).getByRole("button", { name: "查看详情" })
    expect(toggle.getAttribute("aria-expanded")).toBe("false")
    fireEvent.click(toggle)
    expect(toggle.getAttribute("aria-expanded")).toBe("true")
    expect(within(rows[0]).getByText("Admin (admin)")).toBeTruthy()
    expect(within(rows[0]).getByText("admin@example.com")).toBeTruthy()

    fireEvent.click(within(rows[0]).getByRole("button", { name: "收起" }))
    expect(within(rows[0]).queryByText("Admin (admin)")).toBeNull()
  })
})
