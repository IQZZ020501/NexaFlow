/* @jsxImportSource react */
import { describe, expect, test } from "bun:test"

import { translate } from "./helpers/translations"
import {  type Language, type TFunction } from "@/i18n"
import {
  toolDisplayDescription,
  toolDisplayName,
  toolActivityName,
  toolInputSummary,
  toolOutputText,
  toolSourceDisplayName,
  withArtifactDownloadLinks,
  withArtifactDownloadLinksInContent,
} from "../src/lib/tool-display"

const t = ((key: string) => key) as TFunction
const translated = (language: Language) =>
  ((key, values) => translate(language, key, values)) as TFunction

describe("tool display helpers", () => {
  test("explains unsupported image options in the chat language", () => {
    const image = {
      tool_kind: "builtin",
      tool_name: "generate_image",
      status: "failed",
    }
    for (const language of ["zh-Hans", "zh-Hant", "en"] as const) {
      const t = translated(language)
      for (const [output, message] of [
        ["This image model only supports 1K resolution.", "当前生图模型仅支持 1K 分辨率，请调整分辨率或更换模型。"],
        ["This image model does not support the requested quality.", "当前生图模型不支持此画质，请选择自动画质或更换模型。"],
        ["This image model does not support the requested aspect ratio.", "当前生图模型不支持此比例，请调整画幅或更换模型。"],
      ] as const) {
        expect(toolOutputText({ ...image, output }, t)).toBe(t(message))
      }
    }
  })

  test("localizes web search configuration and provider failures", () => {
    const tool = { kind: "builtin", function_name: "web_search", display_name: "", description: "" }
    const mcp = { ...tool, kind: "mcp", display_name: "web_search", description: "Tavily" }
    expect(toolDisplayName(mcp, t)).toBe("web_search")
    expect(toolDisplayDescription(mcp, t)).toBe("Tavily")
    for (const [language, label] of [
      ["zh-Hans", "联网搜索"],
      ["zh-Hant", "連網搜尋"],
      ["en", "Web search"],
    ] as const) {
      const t = translated(language)
      expect(toolDisplayName(tool, t)).toBe(label)
      expect(toolDisplayDescription(tool, t)).toContain("SearXNG")
      expect(toolDisplayDescription({ ...tool, availability: "unavailable" }, t))
        .toBe(t("尚未配置联网搜索，请联系管理员设置 SearXNG。"))
      expect(
        toolOutputText(
          {
            tool_kind: "builtin",
            tool_name: "web_search",
            status: "failed",
            output: "Web search timed out.",
          },
          t
        )
      ).toBe(t("联网搜索超时。"))
    }
  })

  test("localizes activity while preserving the English skill catalog name", () => {
    for (const language of ["zh-Hans", "zh-Hant", "en"] as const) {
      const t = translated(language)
      for (const [tool_name, key] of [
        ["activate_tools", "启用工具"],
        ["search_tools", "搜索工具"],
        ["read_tool_result", "读取工具结果"],
        ["read_conversation_history", "读取历史对话"],
        ["read_referenced_conversation", "读取引用对话"],
        ["load_skill", "加载技能"],
        ["read_skill_file", "读取技能文件"],
        ["run_skill_script", "运行技能脚本"],
        ["install_skill_dependencies", "安装技能依赖"],
      ] as const) {
        expect(toolActivityName({ tool_name, tool_label: tool_name }, t)).toBe(
          t(key)
        )
      }
      const tool = toolActivityName({ tool_name: "github_list_pulls" }, t)
      expect(t("{tool} × {count}", { tool, count: 4 })).toBe(
        `${t("查看 GitHub PR 列表")} × 4`
      )
    }
    const tool = {
      function_name: "run_skill_script",
      display_name: "Skill script",
      description: "",
    }
    expect(toolDisplayName(tool, translated("en"))).toBe(tool.display_name)
  })

  test("localizes automation operations and stale approvals", () => {
    for (const language of ["zh-Hans", "zh-Hant", "en"] as const) {
      const t = translated(language)
      for (const [name, key] of [
        ["create_automation", "创建自动化"],
        ["list_automations", "查询自动化"],
        ["update_automation", "编辑自动化"],
        ["pause_automation", "暂停自动化"],
        ["resume_automation", "恢复自动化"],
        ["delete_automation", "删除自动化"],
      ] as const) {
        expect(
          toolActivityName({ tool_name: name, tool_kind: "builtin" }, t)
        ).toBe(t(key))
      }
      expect(
        toolOutputText(
          {
            tool_kind: "builtin",
            tool_name: "update_automation",
            status: "failed",
            output:
              "This automation changed after review. Refresh the list and request new approval.",
          },
          t
        )
      ).toBe(t("自动化已变更，请重新确认"))
      expect(
        toolOutputText(
          {
            tool_kind: "integration",
            status: "failed",
            output:
              "No external task was created. For scheduled work use create_automation. If unavailable or declined, explain that scheduling did not succeed. Ask before creating a separate reminder.",
          },
          t
        )
      ).toBe(
        t("未写入第三方应用。定时执行请使用平台自动化，创建待办或日程需要明确指定。")
      )
    }
  })

  test("preserves successful integration output and unrelated tool errors", () => {
    const output = "The integration platform rejected the request."
    for (const [tool_kind, status] of [
      ["integration", "succeeded"],
      ["mcp", "failed"],
    ]) {
      expect(toolOutputText({ tool_kind, status, output }, t)).toBe(output)
    }
  })

  test("uses natural action labels in chat and preserves configured tool names", () => {
    for (const [language, knowledge, command] of [
      ["zh-Hans", "查阅知识库", "运行命令"],
      ["zh-Hant", "查閱知識庫", "執行指令"],
      ["en", "Consult knowledge base", "Run command"],
    ] as const) {
      expect(
        toolActivityName(
          { tool_name: "custom_search", tool_kind: "knowledge" },
          translated(language)
        )
      ).toBe(knowledge)
      expect(
        toolActivityName({ tool_name: "bash" }, translated(language))
      ).toBe(command)
    }
    expect(
      toolActivityName({ tool_name: "mcp_tavily_search_a1b2c3d4" }, t)
    ).toBe("搜索网页")
    expect(
      toolActivityName({ tool_name: "mcp_tavily_research_a1b2c3d4" }, t)
    ).toBe("Tavily 深度研究")
    expect(
      toolOutputText(
        {
          tool_kind: "mcp",
          status: "failed",
          output: "MCP tool lookup timed out.",
        },
        translated("zh-Hans")
      )
    ).toBe("工具 lookup 调用超时。")
    expect(toolActivityName({ tool_name: "tavily_extract" }, t)).toBe(
      "读取网页"
    )
    expect(
      toolActivityName(
        { tool_name: "custom_tool", tool_label: "My custom tool" },
        t
      )
    ).toBe("My custom tool")
  })

  test("summarizes commands and searches without changing their input", () => {
    const input = { command: "  python report.py\n  --output report.pdf  " }
    expect(toolInputSummary(input)).toEqual({
      text: "python report.py --output report.pdf",
      isCode: true,
    })
    expect(input.command).toContain("\n")
    expect(
      toolInputSummary({ command: " ", query: " 年度报告\n收入 " })
    ).toEqual({
      text: "年度报告 收入",
      isCode: false,
    })
  })

  test("keeps unknown arguments out of collapsed summaries", () => {
    expect(toolInputSummary()).toBeNull()
    expect(
      toolInputSummary({ token: "private", password: "private" })
    ).toBeNull()
    expect(
      toolInputSummary({ query: { token: "private" }, command: 42 })
    ).toBeNull()
    expect(
      toolInputSummary({ filename: "报告.pdf", token: "private" })
    ).toEqual({
      text: "报告.pdf",
      isCode: true,
    })
  })

  test("bounds long summaries without breaking Unicode characters", () => {
    const query = "📄".repeat(100)
    const summary = toolInputSummary({ query, token: "private" })
    expect(summary?.text).toBe(`${"📄".repeat(96)}…`)
    expect(summary?.fullText).toBe(query)
  })

  test("preserves the whole authenticated artifact path when normalizing links", () => {
    const id = "23291174-58e4-42ad-9656-2ee0aad1328a"
    const file = {
      artifact_id: id,
      filename: "report.html",
      relative_path: "reports/report.html",
      download_url: "/api/v1/artifacts/expired",
    }
    const result = withArtifactDownloadLinks(
      "[report](/api/v1/artifacts/expired)",
      [{ tool_name: "create_artifact", status: "succeeded", output: file }]
    )
    expect(result).toBe(
      `[reports/report.html](/api/v1/artifacts/${id}/content)`
    )
    expect(
      withArtifactDownloadLinksInContent(
        `filename: report.html\n/api/v1/artifacts/${id}/content`
      )
    ).toBe(
      `filename: report.html\n[report.html](/api/v1/artifacts/${id}/content)`
    )
  })

  test("localizes bash and expands command artifact lists", () => {
    for (const [language, label] of [
      ["zh-Hans", "命令行"],
      ["zh-Hant", "命令列"],
      ["en", "Command line"],
    ] as const) {
      expect(
        toolDisplayName(
          {
            function_name: "bash",
            display_name: "Command line",
            description: "Shell",
          },
          translated(language)
        )
      ).toBe(label)
    }
    const content = withArtifactDownloadLinks(
      "result.txt: /api/v1/artifacts/shell-token",
      [
        {
          tool_name: "bash",
          status: "succeeded",
          output: {
            exit_code: 7,
            artifacts: [
              {
                filename: "result.txt",
                download_url: "/api/v1/artifacts/shell-token",
              },
            ],
          },
        },
      ]
    )
    expect(content).toContain("[result.txt](/api/v1/artifacts/shell-token)")
  })
  test("localizes built-in tool display names", () => {
    expect(
      toolDisplayName(
        {
          function_name: "create_artifact",
          display_name: "Create document or page",
          description: "Creates a file",
        },
        t
      )
    ).toBe("创建文件")
    expect(
      toolDisplayName(
        {
          function_name: "documents_skill",
          display_name: "Documents Skill",
          description: "Creates DOCX files",
        },
        t
      )
    ).toBe("生成 Word")
    expect(
      toolDisplayName(
        {
          function_name: "pptx_skill",
          display_name: "PPTX Skill",
          description: "Creates PPTX decks",
        },
        t
      )
    ).toBe("生成 PPT")
    expect(
      toolDisplayName(
        {
          function_name: "pdf_skill",
          display_name: "PDF Skill",
          description: "Creates PDFs",
        },
        t
      )
    ).toBe("生成 PDF")
    expect(
      toolDisplayName(
        {
          function_name: "spreadsheets_skill",
          display_name: "Spreadsheets Skill",
          description: "Creates workbooks",
        },
        t
      )
    ).toBe("生成 Excel")
    expect(
      toolDisplayName(
        {
          function_name: "generate_image",
          display_name: "Generate image",
          description: "Creates an image",
        },
        t
      )
    ).toBe("图片生成")
  })

  test("falls back to the configured display name for custom tools", () => {
    expect(
      toolDisplayName(
        {
          function_name: "search_web",
          display_name: "Web Search",
          description: "Searches the web",
        },
        t
      )
    ).toBe("Web Search")
  })

  test("localizes built-in tool display descriptions", () => {
    expect(
      toolDisplayDescription(
        {
          function_name: "create_artifact",
          display_name: "Create document or page",
          description: "Creates a file",
        },
        t
      )
    ).toBe(
      "根据文件名和内容创建可下载文件；文本文件直接保存，复杂格式由平台生成。"
    )
    expect(
      toolDisplayDescription(
        {
          function_name: "pdf_skill",
          display_name: "PDF Skill",
          description: "Creates PDFs",
        },
        t
      )
    ).toBe("加载 PDF 处理指引，在沙箱中读取、转换或修改 PDF。")
    expect(
      toolDisplayDescription(
        {
          function_name: "pptx_skill",
          display_name: "PPTX Skill",
          description: "Creates PPTX decks",
        },
        t
      )
    ).toBe("加载 PPT 处理指引，在沙箱中自由设计或修改演示文稿。")
  })

  test("localizes the skill script in the tool catalog", () => {
    const tool = { function_name: "run_skill_script", display_name: "raw", description: "raw" }
    expect(toolDisplayName(tool, translated("zh-Hans"))).toBe("技能脚本")
    expect(toolDisplayName(tool, translated("zh-Hant"))).toBe("技能指令碼")
    expect(toolDisplayName(tool, translated("en"))).toBe("Skill script")
    for (const language of ["zh-Hans", "zh-Hant", "en"] as const) {
      expect(toolDisplayDescription(tool, translated(language))).toContain("JavaScript")
    }
  })

  test("translates the artifact tool in all supported languages", () => {
    const tool = {
      function_name: "create_artifact",
      display_name: "Create document or page",
      description: "Creates a file",
    }

    expect(toolDisplayName(tool, translated("zh-Hans"))).toBe("创建文件")
    expect(toolDisplayName(tool, translated("zh-Hant"))).toBe("建立檔案")
    expect(toolDisplayName(tool, translated("en"))).toBe("Create file")
    expect(toolDisplayDescription(tool, translated("zh-Hant"))).toBe(
      "根據檔名和內容建立可下載檔案；文字檔案直接儲存，複雜格式由平台產生。"
    )
    expect(toolDisplayDescription(tool, translated("en"))).toBe(
      "Create a downloadable file from its name and content; text files are saved directly and complex formats are generated by the platform."
    )
  })

  test("translates renderer names in all supported languages", () => {
    const renderers = [
      ["documents_skill", "生成 Word", "產生 Word", "Generate Word"],
      ["pdf_skill", "生成 PDF", "產生 PDF", "Generate PDF"],
      ["pptx_skill", "生成 PPT", "產生 PPT", "Generate PowerPoint"],
      ["spreadsheets_skill", "生成 Excel", "產生 Excel", "Generate Excel"],
    ] as const
    for (const [function_name, hans, hant, en] of renderers) {
      const tool = { function_name, display_name: "Renderer", description: "" }
      expect(toolDisplayName(tool, translated("zh-Hans"))).toBe(hans)
      expect(toolDisplayName(tool, translated("zh-Hant"))).toBe(hant)
      expect(toolDisplayName(tool, translated("en"))).toBe(en)
    }
  })

  test("falls back to the configured description for custom tools", () => {
    expect(
      toolDisplayDescription(
        {
          function_name: "search_web",
          display_name: "Web Search",
          description: "Searches the web",
        },
        t
      )
    ).toBe("Searches the web")
  })

  test("localizes built-in tool sources", () => {
    expect(toolSourceDisplayName({ kind: "builtin", name: "Builtin" }, t)).toBe(
      "内置"
    )
  })

  test("falls back to the source name for external sources", () => {
    expect(toolSourceDisplayName({ kind: "mcp", name: "Search MCP" }, t)).toBe(
      "Search MCP"
    )
  })

  test("repairs flattened lists and tables without flattening normal source code", () => {
    const flat =
      "## 下载 - [a.xlsx](/api/v1/artifacts/x) ## 结构 | 工作表 | 列 | |---|---| | 员工 | 15 | ## 校验 - 通过 - 完成"
    const result = withArtifactDownloadLinks(flat, [])
    expect(result).toContain(
      "## 结构\n\n| 工作表 | 列 |\n|---|---|\n| 员工 | 15 |"
    )
    expect(result).toContain("## 校验\n\n- 通过\n- 完成")
    const normal =
      "## A - B\n\n```md\n" + flat + "\n```\n\n# A title with spaces"
    expect(withArtifactDownloadLinks(normal, [])).toBe(normal)
  })

  test("recovers a code opener after a heading and leaves its body intact", () => {
    const answer =
      "## 原始输出（主探测脚本） ``` === 进程信息 ===\n  a  b\n```\n\n## 结论 1. **打开**：100 2. **关闭**：100"
    const result = withArtifactDownloadLinks(answer, [])
    expect(result).toContain(
      "## 原始输出（主探测脚本）\n\n```\n=== 进程信息 ===\n  a  b\n```"
    )
    expect(result).toContain("## 结论\n\n1. **打开**：100\n2. **关闭**：100")
    expect(withArtifactDownloadLinks(result, [])).toBe(result)
  })

  test("never guesses a shared basename or overwrites a longer known URL", () => {
    const files = ["north", "south"].map((folder, index) => ({
      filename: "sales.pdf",
      relative_path: folder + "/sales.pdf",
      download_url: "/api/v1/artifacts/sales" + (index ? "-2" : ""),
    }))
    const value = withArtifactDownloadLinks(
      "[sales.pdf](/api/v1/artifacts/old)\n[north/sales.pdf](/api/v1/artifacts/expired)\n[north/sales.pdf](/api/v1/artifacts/sales-2)",
      [{ tool_name: "bash", status: "succeeded", output: { artifacts: files } }]
    )
    expect(value).toBe(
      "[sales.pdf](/api/v1/artifacts/old)\n[north/sales.pdf](/api/v1/artifacts/sales)\n[south/sales.pdf](/api/v1/artifacts/sales-2)"
    )
  })

  test("resolves stale links against distinct successful paths with multiple files", () => {
    const id = "6c266a92-ef83-41f0-aea7-2fcfa44b5001"
    const files = [
      { filename: "a.xlsx", download_url: "/api/v1/artifacts/x" },
      {
        filename: "b.pdf",
        download_url: "/api/v1/artifacts/ok",
        artifact_id: id,
      },
    ]
    const value = withArtifactDownloadLinks(
      "[a.xlsx](/api/v1/artifacts/x)\n[b.pdf](/api/v1/artifacts/stale)\n[website](https://example.org)",
      [{ tool_name: "bash", status: "succeeded", output: { artifacts: files } }]
    )
    expect(value).not.toContain("stale")
    expect(value).toContain("[website](https://example.org)")
    expect(value.match(/\[b\.pdf\]/g)).toHaveLength(1)
    expect(value).toContain(`/api/v1/artifacts/${id}/content`)
  })

  test("normalizes absolute artifact URLs and keeps the latest file version", () => {
    const oldUrl = "/api/v1/artifacts/old-token"
    const latestUrl = "/api/v1/artifacts/latest-token"
    const value = withArtifactDownloadLinks(
      `下载：https://chat.kimi.com${latestUrl}`,
      [
        {
          tool_name: "create_artifact",
          status: "succeeded",
          output: { filename: "论文.docx", download_url: oldUrl },
        },
        {
          tool_name: "create_artifact",
          status: "succeeded",
          output: { filename: "论文.docx", download_url: latestUrl },
        },
      ]
    )

    expect(value).toBe(`下载：[论文.docx](${latestUrl})`)
    expect(value).not.toContain("chat.kimi.com")
    expect(value).not.toContain(oldUrl)
  })

  test("links artifacts returned by built-in Skill tools", () => {
    const url = "/api/v1/artifacts/pptx-token"
    const value = withArtifactDownloadLinks("文件已生成：review.pptx", [
      {
        tool_name: "pptx_skill",
        status: "succeeded",
        output: { filename: "review.pptx", download_url: url },
      },
    ])

    expect(value).toContain(`[review.pptx](${url})`)
  })

  test("shows a generated image preview and its downloadable filename", () => {
    const url = "/api/v1/artifacts/83ccbf9c-7c17-4d78-a46d-637bb88ef48e"
    const signedUrl = "/api/v1/artifacts/eyJhbGciOiJIUzI1NiJ9.signed"
    const value = withArtifactDownloadLinks(
      [
        "画好了。",
        "- 文件名：`generated-image-a1b2.png`",
        `- 预览链接：[点击预览](${signedUrl}/preview)`,
        `- 下载链接：[generated-image-a1b2.png](${signedUrl})`,
      ].join("\n"),
      [
        {
          tool_name: "generate_image",
          status: "succeeded",
          output: {
            artifact_id: "83ccbf9c-7c17-4d78-a46d-637bb88ef48e",
            filename: "generated-image-a1b2.png",
            download_url: signedUrl,
            preview_url: `${signedUrl}/preview`,
          },
        },
      ]
    )
    expect(value).toContain(`![generated-image-a1b2.png](${url}/preview)`)
    expect(value).toContain(`[generated-image-a1b2.png](${url})`)
    expect(value).not.toContain("预览链接")
    expect(value).not.toContain("点击预览")
    expect(value).not.toContain(signedUrl)
  })

  test("keeps an image already embedded by the agent without duplicating or rewriting it", () => {
    const url = "/api/v1/artifacts/83ccbf9c-7c17-4d78-a46d-637bb88ef48e"
    const value = withArtifactDownloadLinks(
      `- 预览链接：点击预览\n\n![生成图片](${url}/preview)`,
      [
        {
          tool_name: "generate_image",
          status: "succeeded",
          output: {
            artifact_id: "83ccbf9c-7c17-4d78-a46d-637bb88ef48e",
            filename: "generated.png",
            download_url: url,
            preview_url: `${url}/preview`,
          },
        },
      ]
    )

    expect(value).not.toContain("预览链接")
    expect(value).toContain(`![生成图片](${url}/preview)`)
    expect(value).toContain(`[generated.png](${url})`)
    expect(value.match(/\/preview/g)).toHaveLength(1)
  })

  test("keeps multiple generated images that share the friendly filename", () => {
    const firstId = "83ccbf9c-7c17-4d78-a46d-637bb88ef48e"
    const secondId = "9f71a7fe-2752-4ee2-8c63-d1fc8780e7bd"
    const events = [firstId, secondId].map((artifactId) => ({
      tool_name: "generate_image",
      status: "succeeded",
      output: {
        artifact_id: artifactId,
        filename: "generated-image.png",
        download_url: `/api/v1/artifacts/${artifactId}`,
        preview_url: `/api/v1/artifacts/${artifactId}/preview`,
      },
    }))

    const value = withArtifactDownloadLinks("两张图片都生成好了。", events)

    expect(value).toContain(
      `[generated-image.png](/api/v1/artifacts/${firstId})`
    )
    expect(value).toContain(
      `[generated-image.png](/api/v1/artifacts/${secondId})`
    )
    expect(value.match(/!\[generated-image\.png\]/g)).toHaveLength(2)
  })

  test("leaves a preview URL untouched without a verified tool event", () => {
    const previewUrl =
      "/api/v1/artifacts/d027f57a-d1e2-411e-9aef-692362dfe8ba/preview"
    const content = `- 预览：${previewUrl}`

    const value = withArtifactDownloadLinks(content, [])

    expect(value).toBe(content)
  })

  test("does not duplicate a bare UUID image preview when its tool event is present", () => {
    const artifactId = "d027f57a-d1e2-411e-9aef-692362dfe8ba"
    const downloadUrl = `/api/v1/artifacts/${artifactId}`
    const previewUrl = `${downloadUrl}/preview`
    const value = withArtifactDownloadLinks(`- 预览：${previewUrl}`, [
      {
        tool_name: "generate_image",
        status: "succeeded",
        output: {
          artifact_id: artifactId,
          filename: "generated-image.png",
          download_url: downloadUrl,
          preview_url: previewUrl,
        },
      },
    ])

    expect(value.match(/!\[generated-image\.png\]/g)).toHaveLength(1)
    expect(value).not.toContain(`预览：${previewUrl}`)
    expect(value).toContain(`[generated-image.png](${downloadUrl})`)
  })

  test("embeds a UUID preview written as a Markdown link in the answer", () => {
    const artifactId = "d027f57a-d1e2-411e-9aef-692362dfe8ba"
    const downloadUrl = `/api/v1/artifacts/${artifactId}`
    const previewUrl =
      "/api/v1/artifacts/d027f57a-d1e2-411e-9aef-692362dfe8ba/preview"
    const content = `- 预览：[${previewUrl}](${previewUrl})`

    const value = withArtifactDownloadLinks(content, [
      {
        tool_name: "generate_image",
        status: "succeeded",
        output: {
          artifact_id: artifactId,
          filename: "generated-image.png",
          download_url: downloadUrl,
          preview_url: previewUrl,
        },
      },
    ])

    expect(value).toContain(`![generated-image.png](${previewUrl})`)
    expect(value).not.toContain(`预览：[${previewUrl}]`)
  })

  test("does not turn arbitrary preview links into images", () => {
    const content =
      "- 预览：https://example.com/image.png\n- 预览：/api/v1/artifacts/not-a-uuid/preview"
    expect(withArtifactDownloadLinks(content, [])).toBe(content)
  })

  test("replaces a copied artifact token with the verified filename link", () => {
    const validUrl = "/api/v1/artifacts/valid-token"
    const copiedUrl = "/api/v1/artifacts/copied-token"
    const value = withArtifactDownloadLinks(
      `下载链接：[${copiedUrl}](${copiedUrl})`,
      [
        {
          tool_name: "create_artifact",
          status: "succeeded",
          output: { filename: "verify_stream.py", download_url: validUrl },
        },
      ]
    )

    expect(value).toBe(`下载链接：[verify_stream.py](${validUrl})`)
    expect(value).not.toContain(copiedUrl)
  })

  test("normalizes raw artifact URLs in log content", () => {
    const url = "/api/v1/artifacts/production-token"
    const value = withArtifactDownloadLinksInContent(
      `文件名：校外培训行政处罚相关条例汇编.docx\n下载链接：${url}`
    )

    expect(value).toContain(`[校外培训行政处罚相关条例汇编.docx](${url})`)
    expect(value).not.toContain(`下载链接：${url}`)
  })

  test("normalizes links split by whitespace and ignores unmentioned artifacts", () => {
    const url = "/api/v1/artifacts/document-token"
    const tempUrl = "/api/v1/artifacts/test-token"
    const value = withArtifactDownloadLinks(
      `文件名：规章制度（通用模板）.docx\n下载：[规章制度（通用模板）.docx]\n(${url})`,
      [
        {
          tool_name: "create_artifact",
          status: "succeeded",
          output: { filename: "规章制度（通用模板）.docx", download_url: url },
        },
        {
          tool_name: "create_artifact",
          status: "succeeded",
          output: { filename: "test_docx.py", download_url: tempUrl },
        },
      ]
    )

    expect(value).toContain(`[规章制度（通用模板）.docx](${url})`)
    expect(value).not.toContain(tempUrl)
    expect(value).not.toContain("test_docx.py")
  })
})
