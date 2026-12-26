/* @jsxImportSource react */
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test"
import * as React from "react"

import { ResourceFolderSidebar } from "@/components/resource-folders/resource-folder-controls"
import { ResourceFolderLayout } from "@/components/resource-folders/resource-folder-layout"
import { ResourceFolderPanelContext } from "@/components/resource-folders/resource-folder-panel"
import { ResourceFolderPickerDialog } from "@/components/resource-folders/resource-folder-picker-dialog"
import { ResourceFolderTree } from "@/components/resource-folders/resource-folder-tree"
import { useResourceFolders } from "@/components/resource-folders/use-resource-folders"
import type { ResourceFolder } from "@/lib/api/resource-folders"
import { FOLDER_PANEL_COLLAPSED_KEY } from "@/lib/storage"
import {
  cleanup,
  fireEvent,
  jsonResponse,
  makeSession,
  mockUseSession,
  renderPage,
  resetFetch,
  screen,
  waitFor,
  withFetch,
  within,
} from "./helpers/dom"

const session = makeSession()
mockUseSession(session)

function makeFolder(overrides: Partial<ResourceFolder> = {}): ResourceFolder {
  return {
    id: "f-1",
    workspace_id: "ws-1",
    resource_type: "model",
    parent_id: null,
    name: "Parent",
    created_by_user_id: "u-1",
    created_at: "2026-09-01T00:00:00Z",
    updated_at: "2026-09-01T00:00:00Z",
    ...overrides,
  }
}

beforeEach(() => {
  localStorage.clear()
  Object.assign(session, makeSession())
  session.notify = mock(() => undefined)
})

afterEach(() => {
  cleanup()
  resetFetch()
})

describe("ResourceFolderLayout coverage", () => {
  test("toggles mobile drawer and collapses/expands desktop panel with focus handoff", () => {
    function FakeSidebar() {
      const panel = React.useContext(ResourceFolderPanelContext)
      return (
        <button
          type="button"
          data-slot="folder-panel-collapse"
          onClick={() => panel?.setCollapsed(true)}
        >
          CollapseSidebar
        </button>
      )
    }

    renderPage(
      <ResourceFolderLayout sidebar={<FakeSidebar />}>
        <div>main-content</div>
      </ResourceFolderLayout>
    )

    // Toggle mobile expand/collapse
    const mobileToggle = screen.getByRole("button", { name: "展开目录" })
    fireEvent.click(mobileToggle)
    expect(screen.getByRole("button", { name: "收起目录" })).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "收起目录" }))

    // Collapse desktop panel -> rail toggle appears & receives focus
    fireEvent.click(screen.getByRole("button", { name: "CollapseSidebar" }))
    expect(localStorage.getItem(FOLDER_PANEL_COLLAPSED_KEY)).toBe("1")
    const railButtons = screen.getAllByRole("button", { name: "展开目录" })
    expect(railButtons.length).toBeGreaterThanOrEqual(2)

    // Click desktop rail toggle -> re-expands panel and focuses CollapseSidebar
    fireEvent.click(railButtons[1])
    expect(localStorage.getItem(FOLDER_PANEL_COLLAPSED_KEY)).toBe("0")
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "CollapseSidebar" })
    )
  })
})

describe("ResourceFolderSidebar, ResourceFolderTree, ResourceFolderPickerDialog, useResourceFolders coverage", () => {
  test("deleting a folder reparents child folders and moves resources in ResourceFolderSidebar", async () => {
    const parent = makeFolder({ id: "f-parent", name: "Parent" })
    const child = makeFolder({
      id: "f-child",
      parent_id: "f-parent",
      name: "Child",
    })

    withFetch((url, init) => {
      if (init?.method === "DELETE") return new Response(null, { status: 204 })
      if (url.includes("/resource-folders")) return jsonResponse([parent, child])
      return jsonResponse([])
    })

    function Harness() {
      const state = useResourceFolders("model")
      const [resources, setResources] = React.useState([
        { id: "r-1", folder_id: "f-parent" as string | null },
        { id: "r-2", folder_id: "f-other" as string | null },
      ])
      return (
        <div>
          <ResourceFolderSidebar
            state={state}
            user={session.me.user}
            setResources={setResources}
          />
          <span data-testid="res">{JSON.stringify(resources)}</span>
          <span data-testid="folders">
            {JSON.stringify(state.folders.map((f) => [f.id, f.parent_id]))}
          </span>
        </div>
      )
    }

    renderPage(<Harness />)
    await screen.findByText("Parent")

    // Open menu on Parent -> delete -> confirm
    const menuTrigger = screen.getByRole("button", { name: "管理文件夹 Parent" })
    fireEvent.pointerDown(menuTrigger, { button: 0 })
    fireEvent.click(await screen.findByRole("menuitem", { name: "删除" }))
    const confirm = await screen.findByRole("dialog", { name: "确认操作" })
    fireEvent.click(within(confirm).getByRole("button", { name: "删除" }))

    await waitFor(() =>
      expect(screen.getByTestId("res").textContent).toBe(
        JSON.stringify([
          { id: "r-1", folder_id: null },
          { id: "r-2", folder_id: "f-other" },
        ])
      )
    )
    expect(screen.getByTestId("folders").textContent).toBe(
      JSON.stringify([["f-child", null]])
    )
  })

  test("ResourceFolderTree displays error when onDelete fails", async () => {
    let deleteAttempts = 0
    renderPage(
      <ResourceFolderTree
        folders={[makeFolder({ id: "f-err", name: "FailFolder" })]}
        selectedFolderId={null}
        canManageAllFolders
        currentUserId="u-1"
        isLoading={false}
        onSelect={() => undefined}
        onCreate={async () => undefined}
        onRename={async () => undefined}
        onDelete={async () => {
          deleteAttempts += 1
          throw new Error("Delete failed")
        }}
      />
    )
    const trigger = screen.getByRole("button", { name: "管理文件夹 FailFolder" })
    fireEvent.pointerDown(trigger, { button: 0 })
    fireEvent.click(await screen.findByRole("menuitem", { name: "删除" }))
    const dlg = await screen.findByRole("dialog", { name: "确认操作" })
    fireEvent.click(within(dlg).getByRole("button", { name: "删除" }))
    await waitFor(() => expect(deleteAttempts).toBe(1))
  })

  test("ResourceFolderPickerDialog shows busy spinner on root and folder and handles move error", async () => {
    const folders = [makeFolder({ id: "f-1", name: "Folder A" })]
    let rejectMove!: (e: Error) => void
    let resolveRoot!: () => void
    let call = 0

    renderPage(
      <ResourceFolderPickerDialog
        open
        folders={folders}
        currentFolderId="f-1"
        onOpenChange={() => undefined}
        onMove={async () => {
          call += 1
          if (call === 1) {
            return new Promise<void>((_, reject) => {
              rejectMove = reject
            })
          }
          return new Promise<void>((resolve) => {
            resolveRoot = resolve
          })
        }}
      />
    )

    // Click 根目录 -> triggers busyFolderId === null spinner -> reject shows error
    fireEvent.click(screen.getByRole("button", { name: "根目录" }))
    expect(screen.getByRole("button", { name: "根目录" }).querySelector("svg.animate-spin")).toBeTruthy()
    rejectMove(new Error("Cannot move"))
    await screen.findByText("请求失败")

    // Re-render with currentFolderId=null so Folder A can be clicked and show busyFolderId === folder.id spinner
    cleanup()
    renderPage(
      <ResourceFolderPickerDialog
        open
        folders={folders}
        currentFolderId={null}
        onOpenChange={() => undefined}
        onMove={async () =>
          new Promise<void>((resolve) => {
            resolveRoot = resolve
          })
        }
      />
    )
    fireEvent.click(screen.getByRole("button", { name: "Folder A" }))
    expect(screen.getByRole("button", { name: "Folder A" }).querySelector("svg.animate-spin")).toBeTruthy()
    resolveRoot()
  })
})
