/* @jsxImportSource react */
import { beforeEach, describe, expect, test } from "bun:test"
import JSZip from "jszip"
import { SkillDialog } from "@/components/tools/skill-dialog"
import {
  attachmentIssue,
  MAX_SKILL_BYTES,
  zipSkillFolder,
} from "@/components/tools/skill-files"
import {
  cleanup,
  fireEvent,
  jsonResponse,
  renderPage,
  screen,
  waitFor,
  withFetch,
  within,
} from "./helpers/dom"

const markdown =
  "---\nname: reports\ndescription: Summaries\nlicense: MIT\n---\n# Report"
const draft = {
  name: "reports",
  description: "Summaries",
  definition: {
    instructions: "# Report",
    files: {
      "SKILL.md": btoa(markdown),
      "scripts/main.py": btoa("print(42)"),
      "references/guide.md": btoa("## Steps\n"),
      "assets/data.bin": "AP8=",
    },
  },
}

function file(path: string, body = "") {
  const result = new File([body], path.split("/").at(-1)!)
  Object.defineProperty(result, "webkitRelativePath", { value: path })
  return result
}
function show(startImport = true) {
  renderPage(
    <SkillDialog
      open
      startImport={startImport}
      token="test"
      workspaceId="ws-1"
      onMessage={() => undefined}
      onSaved={() => undefined}
      onOpenChange={() => undefined}
    />
  )
}
function click(name: string | RegExp) {
  fireEvent.click(screen.getByRole("button", { name }))
}
function choose(name: string, files: File[]) {
  fireEvent.change(screen.getByLabelText(name), { target: { files } })
}
function drop(files: File[]) {
  const target = screen.getByText("拖入文件或文件夹").parentElement!
  fireEvent.dragOver(target)
  fireEvent.dragLeave(target)
  fireEvent.drop(target, { dataTransfer: { files } })
}

beforeEach(() => {
  const testWindow = window as typeof window & {
    happyDOM: {
      setURL: (url: string) => void
      settings: { handleDisabledFileLoadingAsSuccess: boolean }
    }
  }
  testWindow.happyDOM.setURL("https://nexaflow.example/app/tools")
  testWindow.happyDOM.settings.handleDisabledFileLoadingAsSuccess = true
})

describe("Skill package authoring", () => {
  test("on phones the tree opens on demand and collapses when a file is selected", async () => {
    const { happyDOM } = window as unknown as {
      happyDOM: { setViewport: (size: { width: number }) => void }
    }
    const width = window.innerWidth
    happyDOM.setViewport({ width: 375 })
    try {
      withFetch(() => jsonResponse(draft))
      show()
      choose("选择技能文件", [new File(["bundle"], "skill.zip")])
      await screen.findByDisplayValue("reports")
      expect(screen.queryByRole("navigation")).toBeNull()
      click(/包文件/)
      click("scripts/main.py")
      expect(screen.queryByRole("navigation")).toBeNull()
      click("源码")
      expect(screen.getByText("print(42)")).toBeTruthy()
      click(/包文件/)
      click("SKILL.md")
      expect(screen.getByDisplayValue("# Report")).toBeTruthy()
    } finally {
      cleanup()
      happyDOM.setViewport({ width })
    }
  })

  test("zips a selected folder without losing paths or including local caches, then opens review only", async () => {
    const requests: string[] = []
    let upload: File | undefined
    withFetch((url, options) => {
      requests.push(url)
      upload = (options!.body as FormData).get("file") as File
      return jsonResponse(draft)
    })
    show()
    expect(
      screen.getByLabelText("上传文件夹").hasAttribute("webkitdirectory")
    ).toBe(true)
    click("选择文件")
    click("选择文件夹")
    choose("上传文件夹", [
      file("research/SKILL.md", markdown),
      file("research/scripts/main.py", "print(42)"),
      file("research/.git/config"),
      file("research/.DS_Store"),
      file("research/__pycache__/a.pyc"),
    ])
    await screen.findByDisplayValue("reports")
    expect(requests).toEqual([
      "/api/v1/workspaces/ws-1/agent-skills/imports/inspect",
    ])
    expect(upload?.name).toBe("skill.zip")
    const zip = await JSZip.loadAsync(await upload!.arrayBuffer())
    expect(Object.keys(zip.files)).toEqual(["SKILL.md", "scripts/main.py"])
    expect(await zip.file("SKILL.md")!.async("text")).toBe(markdown)
    expect(await zip.file("scripts/main.py")!.async("text")).toBe("print(42)")
    expect(screen.getByRole("navigation", { name: "包文件" })).toBeTruthy()
    click("scripts/main.py")
    expect(
      screen.getByTitle("预览文件：scripts/main.py").getAttribute("sandbox")
    ).toBe("allow-scripts")
    click("源码")
    expect(screen.getByText("print(42)")).toBeTruthy()
    click("references/guide.md")
    click("源码")
    expect(screen.getByText("## Steps")).toBeTruthy()
    click("预览")
    click("SKILL.md")
    expect(screen.getByText("8 / 12000")).toBeTruthy()
    click("预览")
    expect(screen.getByTitle("技能指令预览").getAttribute("sandbox")).toBe(
      "allow-scripts"
    )
    click("编辑")
    expect(screen.getByDisplayValue("# Report")).toBeTruthy()
    expect(requests).toHaveLength(1)
  })

  test("keeps invalid or oversized folders local, retries by dropping a file, and cancels re-import without changes", async () => {
    let count = 0
    withFetch(() => {
      count++
      return jsonResponse(draft)
    })
    show()
    drop([file("bad/other.txt")])
    await screen.findByText("技能包必须包含且仅包含一个 SKILL.md")
    drop([file("a/SKILL.md"), file("a/../x")])
    await screen.findByText("技能包包含重复或不安全的文件路径")
    drop([new File(["x"], "photo.jpg")])
    await screen.findByText("请上传 SKILL.md 或 zip。")
    expect(count).toBe(0)
    drop([new File([markdown], "SKILL.md")])
    await screen.findByDisplayValue("reports")
    expect(count).toBe(1)
    click("导入技能")
    click("取消")
    expect(screen.getByDisplayValue("reports")).toBeTruthy()
    click("导入技能")
    drop([file("a/SKILL.md", markdown), file("a/assets/sample.csv", "a,b")])
    await screen.findByDisplayValue("reports")
    expect(count).toBe(2)
  })

  test("adds, replaces and removes attachments in the draft and preserves SKILL.md metadata", async () => {
    const saves: unknown[] = []
    withFetch((url, options) => {
      if (url.endsWith("/inspect")) return jsonResponse(draft)
      saves.push(JSON.parse(String(options?.body)))
      return jsonResponse({ id: "saved" })
    })
    show()
    choose("选择技能文件", [new File(["bundle"], "skill.zip")])
    await screen.findByDisplayValue("reports")
    fireEvent.change(screen.getByLabelText("技能指令"), {
      target: { value: "New 😃" },
    })
    expect(screen.getByText("5 / 12000")).toBeTruthy()
    click("添加文件")
    choose("选择附件文件", [new File(["hello"], "test.txt")])
    const path = screen.getByLabelText("包内路径")
    fireEvent.change(path, { target: { value: "SKILL.md" } })
    expect(
      (screen.getByRole("button", { name: "添加" }) as HTMLButtonElement)
        .disabled
    ).toBe(true)
    fireEvent.change(path, { target: { value: "references/test.txt" } })
    click("添加")
    await screen.findByText("hello")
    click("替换文件")
    choose("选择附件文件", [new File(["world"], "new.txt")])
    expect(
      (screen.getByLabelText("包内路径") as HTMLInputElement).readOnly
    ).toBe(true)
    fireEvent.click(
      within(screen.getByRole("dialog", { name: "替换文件" })).getByRole(
        "button",
        { name: "替换文件" }
      )
    )
    await screen.findByText("world")
    click("assets/data.bin")
    click("删除文件")
    click("取消")
    expect(screen.getByText("此文件无法作为文本预览。")).toBeTruthy()
    click("删除文件")
    click("删除")
    await screen.findByDisplayValue("New 😃")
    expect(screen.queryByRole("button", { name: "assets/data.bin" })).toBeNull()
    expect(saves).toEqual([])
    click("保存草稿")
    await waitFor(() => expect(saves).toHaveLength(1))
    expect(saves[0]).toEqual({
      ...draft,
      definition: {
        instructions: "New 😃",
        files: {
          "SKILL.md": btoa(markdown),
          "scripts/main.py": btoa("print(42)"),
          "references/guide.md": btoa("## Steps\n"),
          "references/test.txt": btoa("world"),
        },
      },
    })
  })

  test("keeps a simple draft compact and counts code points before enabling save", async () => {
    show(false)
    expect(screen.queryByRole("navigation")).toBeNull()
    click(/包文件/)
    expect(screen.getByRole("button", { name: "SKILL.md" })).toBeTruthy()
    click(/包文件/)
    fireEvent.change(screen.getByLabelText("显示名称"), {
      target: { value: "Report" },
    })
    fireEvent.change(screen.getByLabelText("描述"), {
      target: { value: "Summaries" },
    })
    const instructions = screen.getByLabelText("技能指令")
    fireEvent.change(instructions, { target: { value: "超".repeat(12001) } })
    const save = screen.getByRole("button", {
      name: "保存草稿",
    }) as HTMLButtonElement
    expect(save.disabled).toBe(true)
    fireEvent.change(instructions, { target: { value: "🚀".repeat(12000) } })
    expect(save.disabled).toBe(false)
    click("添加文件")
    choose("选择附件文件", [file("notes.txt")])
    fireEvent.click(
      within(screen.getByRole("dialog", { name: "添加文件" })).getByRole(
        "button",
        { name: "取消" }
      )
    )
    expect(screen.queryByLabelText("包内路径")).toBeNull()
  })

  test("checks package limits, collisions and roots before reading file contents", async () => {
    const unsafe = "技能包包含重复或不安全的文件路径"
    const limit = "技能包须为 1 字节至 2 MiB，且不超过 64 个文件"
    const max = "技能包不能超过 2 MiB"
    const files = { "SKILL.md": "YQ==", "scripts/run.py": "YWI=" }
    for (const path of [
      "SKILL.md",
      "scripts/SKILL.md",
      "../doc",
      "/doc",
      "doc/",
      "x\\y",
      "a:b",
      "scripts",
      "scripts/run.py",
      "scripts/run.py/a",
      "a".repeat(256),
    ])
      expect(attachmentIssue(files, path, 1, false)).toBe(unsafe)
    expect(
      attachmentIssue(files, "scripts/run.py", MAX_SKILL_BYTES - 1, true)
    ).toBeUndefined()
    expect(
      attachmentIssue(files, "scripts/run.py", MAX_SKILL_BYTES, true)
    ).toBe(max)
    const many = Array.from({ length: 64 }, (_, i) => file("a/file" + i))
    expect(
      attachmentIssue(
        Object.fromEntries(many.map((f) => [f.name, ""])),
        "extra",
        0,
        false
      )
    ).toBe(limit)
    expect(await zipSkillFolder([...many, file("a/SKILL.md")])).toBe(limit)
    expect(
      await zipSkillFolder([file("a/SKILL.md"), file("b/extra.txt")])
    ).toBe(unsafe)
    expect(await zipSkillFolder([file("a/SKILL.md"), file("a/SKILL.md")])).toBe(
      unsafe
    )
    expect(
      await zipSkillFolder([file("a/SKILL.md"), file("a/b/SKILL.md")])
    ).toBe("技能包必须包含且仅包含一个 SKILL.md")
    expect(
      await zipSkillFolder([
        file("a/SKILL.md", "x".repeat(MAX_SKILL_BYTES + 1)),
      ])
    ).toBe(max)
  })
})
