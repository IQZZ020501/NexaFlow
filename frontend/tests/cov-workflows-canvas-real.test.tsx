/* @jsxImportSource react */
import { afterEach, describe, expect, test } from "bun:test"
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react"
import * as React from "react"

import WorkflowCanvas, {
  type WorkflowNodeAddHandler,
} from "@/components/workflows/workflow-canvas"
import type { TFunction } from "@/i18n"
import type { Agent } from "@/lib/api/agents"
import type { WorkflowGraph } from "@/lib/api/workflows"
import { createWorkflowEdge, createWorkflowNode } from "@/lib/workflows/graph"
import { createWorkflowTemplate } from "@/lib/workflows/templates"
import { makeSession, mockUseSession, renderPage } from "./helpers/dom"
import { translate } from "./helpers/translations"

const t: TFunction = (key, values) => translate("zh-Hans", key, values)

const session = makeSession()
mockUseSession(session)

afterEach(() => {
  cleanup()
})

describe("WorkflowCanvas real ReactFlow coverage", () => {
  test("supports addNodeAtCenter, duplicate start/end guard, copy, delete, focusNode, graphRevision, and phone zoom", async () => {
    const origMatchMedia = window.matchMedia
    window.matchMedia = ((query: string) =>
      ({
        matches: query.includes("max-width: 639px"),
        media: query,
        onchange: null,
        addListener: () => undefined,
        removeListener: () => undefined,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        dispatchEvent: () => false,
      }) as MediaQueryList) as typeof window.matchMedia

    try {
      const baseGraph = createWorkflowTemplate("qa", t)!
      baseGraph.viewport = { x: 0, y: 0, zoom: 0.4 }
      const changes: WorkflowGraph[] = []
      let addHandler: WorkflowNodeAddHandler | null = null

      function Harness() {
        const [rev, setRev] = React.useState(1)
        const [graph, setGraph] = React.useState<WorkflowGraph>(baseGraph)
        const [focusNode, setFocusNode] = React.useState<{ id: string } | null>(
          null
        )
        return (
          <div>
            <button
              type="button"
              onClick={() => setFocusNode({ id: "answer" })}
            >
              focus-answer
            </button>
            <button
              type="button"
              onClick={() => {
                setGraph({
                  ...baseGraph,
                  viewport: { x: 10, y: 20, zoom: 1 },
                })
                setRev((r) => r + 1)
              }}
            >
              bump-revision
            </button>
            <WorkflowCanvas
              agent={{ id: "app-1", model_id: "m-1" } as Agent}
              graph={graph}
              graphRevision={rev}
              onChange={(next) => changes.push(next)}
              onAddNodeReady={(handler) => {
                addHandler = handler
              }}
              focusNode={focusNode}
              nodeErrors={{ answer: "模型提示词错误" }}
              readOnly={false}
              t={t}
              models={[]}
              knowledgeBases={[]}
              mcpServers={[]}
              tools={[]}
              agents={[]}
              runtimeStatuses={{}}
            />
          </div>
        )
      }

      renderPage(<Harness />)
      await screen.findByLabelText("提示词")
      expect(addHandler).not.toBeNull()

      // Adding duplicate start/end is a no-op
      act(() => {
        addHandler?.("start")
        addHandler?.("end")
      })

      // Adding a new node via addNodeAtCenter
      act(() => {
        addHandler?.("variable", "临时变量", { value: "abc" })
      })
      await waitFor(() =>
        expect(
          changes.at(-1)?.nodes.some((n) => n.data.title === "临时变量")
        ).toBe(true)
      )

      // Focus node via prop
      fireEvent.click(screen.getByRole("button", { name: "focus-answer" }))

      // Copy a node via node card's More menu
      const moreButtons = screen.getAllByTitle("更多")
      // Second node is "answer" (LLM)
      fireEvent.pointerDown(moreButtons[1]!)
      fireEvent.click(moreButtons[1]!)
      fireEvent.click(await screen.findByRole("menuitem", { name: /复制节点/ }))
      await waitFor(() =>
        expect(
          changes.at(-1)?.nodes.some((n) => n.data.title.includes("副本"))
        ).toBe(true)
      )

      // Delete a node via node card's More menu
      const beforeDeleteCount = changes.at(-1)!.nodes.length
      const moreAfterCopy = screen.getAllByTitle("更多")
      fireEvent.pointerDown(moreAfterCopy[1]!)
      fireEvent.click(moreAfterCopy[1]!)
      fireEvent.click(await screen.findByRole("menuitem", { name: /删除节点/ }))
      fireEvent.click(await screen.findByRole("button", { name: "删除" }))
      await waitFor(() =>
        expect(changes.at(-1)!.nodes.length).toBe(beforeDeleteCount - 1)
      )

      // Undo via button then Redo via button & Ctrl+Y
      const undoBtn = screen.getByRole("button", { name: "撤销上一步" })
      fireEvent.click(undoBtn)
      await waitFor(() =>
        expect(changes.at(-1)!.nodes.length).toBe(beforeDeleteCount)
      )
      const redoBtn = screen.getByRole("button", { name: "重做" })
      fireEvent.click(redoBtn)
      await waitFor(() =>
        expect(changes.at(-1)!.nodes.length).toBe(beforeDeleteCount - 1)
      )
      fireEvent.click(undoBtn)
      await waitFor(() =>
        expect(changes.at(-1)!.nodes.length).toBe(beforeDeleteCount)
      )
      fireEvent.keyDown(window, { ctrlKey: true, key: "y" })
      await waitFor(() =>
        expect(changes.at(-1)!.nodes.length).toBe(beforeDeleteCount - 1)
      )

      // Bump graphRevision to exercise revision reset effect
      fireEvent.click(screen.getByRole("button", { name: "bump-revision" }))
      await waitFor(() =>
        expect(changes.at(-1)!.nodes.length).toBe(beforeDeleteCount - 1)
      )
    } finally {
      window.matchMedia = origMatchMedia
    }
  })

  test("prunes stale branch edges on classifier edit and error edge when disabling error_branch", async () => {
    const start = createWorkflowNode("start", "开始", 0)
    start.id = "start"
    const clf = createWorkflowNode("classifier", "分类器", 1, {
      classes: [
        { label: "产品", handle: "prod" },
        { label: "物流", handle: "ship" },
      ],
    })
    clf.id = "clf"
    const llm = createWorkflowNode("llm", "模型节点", 2, {
      prompt: "hi",
      error_branch: true,
    })
    llm.id = "llm-err"
    const end = createWorkflowNode("end", "结束", 3, {
      outputs: { result: "{{llm-err.text}}" },
    })
    end.id = "end"

    const graph: WorkflowGraph = {
      nodes: [start, clf, llm, end],
      edges: [
        createWorkflowEdge("start", "clf"),
        createWorkflowEdge("clf", "llm-err", "prod"),
        createWorkflowEdge("clf", "end", "ship"),
        createWorkflowEdge("llm-err", "end"),
        createWorkflowEdge("llm-err", "end", "error"),
      ],
      viewport: { x: 0, y: 0, zoom: 1 },
    }
    const changes: WorkflowGraph[] = []
    renderPage(
      <WorkflowCanvas
        agent={{ id: "app-1", model_id: "m-1" } as Agent}
        graph={graph}
        graphRevision={1}
        onChange={(next) => changes.push(next)}
        readOnly={false}
        t={t}
        models={[]}
        knowledgeBases={[]}
        mcpServers={[]}
        tools={[]}
        agents={[]}
        runtimeStatuses={{}}
      />
    )

    // Delete the second classifier class ("物流", handle "ship") -> edge clf(ship)->end is pruned
    const removeBranchButtons = screen.getAllByTitle("删除分支")
    fireEvent.click(removeBranchButtons[1]!)
    await waitFor(() =>
      expect(
        changes.at(-1)?.edges.some((e) => e.sourceHandle === "ship")
      ).toBe(false)
    )

    // Ensure error_branch checkbox is visible (open "更多设置" only if needed)
    let errorCheckbox = screen.queryByLabelText("错误分支")
    if (!errorCheckbox) {
      for (const el of screen.getAllByText("更多设置")) {
        fireEvent.click(el)
      }
      errorCheckbox = await screen.findByLabelText("错误分支")
    }
    fireEvent.click(errorCheckbox)
    await waitFor(() =>
      expect(
        changes.at(-1)?.edges.some((e) => e.sourceHandle === "error")
      ).toBe(false)
    )
  })
})
