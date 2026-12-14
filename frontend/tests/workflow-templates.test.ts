import { expect, test } from "bun:test"
import type { TFunction } from "@/i18n"
import {
  createWorkflowTemplate,
  WORKFLOW_TEMPLATES,
} from "@/lib/workflows/templates"
import { workflowNodeErrors } from "@/lib/workflows/validation"
import { translate } from "./helpers/translations"

const t: TFunction = (key, values) => translate("zh-Hans", key, values)

test("blank uses the server draft; the four ready-made flows have complete wiring in every language", () => {
  expect(createWorkflowTemplate("blank", t)).toBeNull()
  for (const language of ["zh-Hans", "zh-Hant", "en"] as const) {
    for (const { id } of WORKFLOW_TEMPLATES) {
      if (id === "blank") continue
      const graph = createWorkflowTemplate(
        id,
        (key, values) => translate(language, key, values),
        { id: "knowledge-1", embedding_model_id: "embedding" }
      )!
      expect(workflowNodeErrors(graph, t)).toEqual({})
      expect(graph.nodes[0].data.title).toBe(translate(language, "开始节点"))
      const outputs = graph.nodes.at(-1)!.data.config.outputs
      if (id === "classify") {
        expect(outputs).toEqual({})
        expect(
          graph.edges
            .filter((edge) => edge.source === "classify")
            .map((edge) => edge.sourceHandle)
        ).toEqual(["greeting", "feedback", "default"])
        expect(
          graph.nodes.filter((node) => node.data.type === "reply-node")
        ).toHaveLength(3)
      } else {
        expect(outputs).toEqual({ result: "{{answer.text}}" })
        const prompt = graph.nodes.at(-2)!.data.config.prompt
        expect(prompt).toContain("{{start.question}}")
        if (id === "knowledge") {
          expect(prompt).toContain("{{search.data}}")
          expect(graph.nodes[1].data.config.search_mode).toBe("embedding")
        } else if (id === "document") {
          expect(prompt).toContain("{{extract.content}}")
          expect(graph.nodes[1].data.config.document_list).toBe(
            "{{start.files}}"
          )
        }
      }
    }
  }
})

test("the knowledge template requires an explicit knowledge base", () => {
  expect(() => createWorkflowTemplate("knowledge", t)).toThrow("选择知识库")
})
