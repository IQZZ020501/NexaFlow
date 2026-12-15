import type { TFunction, TranslationKey } from "@/i18n"
import type { KnowledgeBase } from "@/lib/api/knowledge"
import type { WorkflowGraph, WorkflowNodeType } from "@/lib/api/workflows"
import {
  createWorkflowEdge,
  defaultNodeConfig,
  knowledgePrompt,
  workflowNodeLabel,
} from "./graph"

export const WORKFLOW_TEMPLATES = [
  { id: "blank", label: "空白工作流" },
  { id: "qa", label: "AI 问答" },
  { id: "knowledge", label: "知识库问答" },
  { id: "document", label: "文档总结" },
  { id: "classify", label: "问题分类与回复" },
] as const satisfies ReadonlyArray<{ id: string; label: TranslationKey }>

export type WorkflowTemplate = (typeof WORKFLOW_TEMPLATES)[number]["id"]

/** Blank workflows keep the server's initial draft. Other templates replace it once. */
export function createWorkflowTemplate(
  template: WorkflowTemplate,
  t: TFunction,
  knowledgeBase?: Pick<KnowledgeBase, "id" | "embedding_model_id">
): WorkflowGraph | null {
  if (template === "blank") return null

  const graph: WorkflowGraph = {
    nodes: [],
    edges: [],
    viewport: { x: 0, y: 0, zoom: template === "classify" ? 0.6 : 0.75 },
  }
  function add(
    id: string,
    type: WorkflowNodeType,
    column: number,
    config: Record<string, unknown> = {},
    title = workflowNodeLabel(type, t),
    y = template === "classify" ? 520 : 80
  ) {
    graph.nodes.push({
      id,
      type: "workflow",
      position: { x: 80 + column * 416, y },
      data: { type, title, config: { ...defaultNodeConfig(type), ...config } },
    })
  }
  function connect(source: string, target: string, handle?: string) {
    graph.edges.push(createWorkflowEdge(source, target, handle))
  }

  add("start", "start", 0)
  if (template === "classify") {
    const branches = [
      {
        handle: "greeting",
        label: t("问候"),
        content: t("你好！有什么可以帮你？"),
      },
      {
        handle: "feedback",
        label: t("意见反馈"),
        content: t("感谢你的反馈。请补充具体情况和改进建议。"),
      },
      {
        handle: "default",
        label: t("其他问题"),
        content: t("请详细描述你的问题，以便我进一步解答。"),
      },
    ]
    add("classify", "classifier", 1, {
      classes: branches
        .slice(0, -1)
        .map(({ handle, label }) => ({ handle, label })),
      default_handle: "default",
    })
    connect("start", "classify")
    branches.forEach(({ handle, label, content }, index) => {
      add(handle, "reply-node", 2, { content }, label, 40 + index * 480)
      connect("classify", handle, handle)
      connect(handle, "end")
    })
    // Only the selected branch runs. Referencing all three answers would fail.
    add("end", "end", 3, { outputs: {} })
    return graph
  }

  const answerColumn = template === "qa" ? 1 : 2
  if (template === "knowledge") {
    if (!knowledgeBase) throw new Error(t("选择知识库"))
    add("search", "knowledge", 1, {
      knowledge_base_ids: [knowledgeBase.id],
      search_mode: knowledgeBase.embedding_model_id ? "embedding" : "keywords",
    })
    add(
      "answer",
      "llm",
      answerColumn,
      {
        prompt: knowledgePrompt("search", "start", t),
      },
      t("AI 回答")
    )
    connect("start", "search")
    connect("search", "answer")
  } else if (template === "document") {
    add("extract", "document-extract-node", 1, {
      document_list: "{{start.files}}",
    })
    add(
      "answer",
      "llm",
      answerColumn,
      {
        system_prompt: t(
          "请根据用户要求总结文档。若未收到文档，请提示用户上传。"
        ),
        prompt: `${t("用户问题")}\n{{start.question}}\n\n${t("文档")}\n{{extract.content}}`,
      },
      t("文档总结")
    )
    connect("start", "extract")
    connect("extract", "answer")
  } else {
    add("answer", "llm", answerColumn, {}, t("AI 回答"))
    connect("start", "answer")
  }
  add("end", "end", answerColumn + 1, {
    outputs: { result: "{{answer.text}}" },
  })
  connect("answer", "end")
  return graph
}
