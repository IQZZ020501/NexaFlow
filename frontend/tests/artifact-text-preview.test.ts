/* @jsxImportSource react */
import { expect, test } from "bun:test"

import { openText } from "@/components/agents/artifacts/preview-runtime/text"

async function preview(source: string, format: string) {
  const container = document.createElement("div")
  const bytes = new TextEncoder().encode(source)
  const viewer = await openText(container, bytes.buffer, format)
  return { container, viewer }
}

test.each(["txt", "log"])(
  "wraps %s as inert UTF-8 text and respects zoom",
  async (format) => {
    const source = "日志\n\t<img src=x>\n<script>alert(1)</script>"
    const { container, viewer } = await preview("\ufeff" + source, format)
    const content = container.querySelector("div")!
    expect(content.style.whiteSpace).toBe("pre-wrap")
    expect(content.textContent).toBe(source)
    expect(container.querySelector("script,img")).toBeNull()
    viewer.render({ sheet: 0, page: 1, zoom: 1.5 })
    expect(content.style.zoom).toBe("1.5")
    viewer.destroy()
    expect(container.childElementCount).toBe(0)
  }
)

test("highlights source without interpreting markup and numbers blank lines", async () => {
  const source = 'const title: string = "<img src=x>"\n\nconsole.log(title)'
  const { container } = await preview(source, "ts")
  const lines = Array.from(container.querySelectorAll("ol > li"))
  expect(lines.map((line) => line.textContent).join("\n")).toBe(source)
  expect(lines[0]?.querySelector("span")?.style.color).toBeTruthy()
  expect(container.querySelector("img")).toBeNull()
})

test("formats and folds JSON without losing exact numbers or duplicate keys", async () => {
  const { container } = await preview(
    '{"id":9007199254740993,"id":[false,null,{"name":"</summary>"}]}',
    "json"
  )
  expect(container.querySelectorAll("details")).toHaveLength(3)
  const group = container.querySelectorAll("details")[1]!
  expect(group.open).toBe(true)
  const label = group.querySelector("summary")!
  expect(label.textContent).toBe('"id": [')
  label.click()
  expect(group.open).toBe(false)
  expect(container.textContent).toBe(
    '{"id": 9007199254740993,"id": [false,null,{"name": "</summary>"}]}'
  )
})

test("keeps JSONL records separate and preserves escaped delimiters", async () => {
  const { container } = await preview(
    '{"value":"a, ] \\"b"}\r\n\n{"value":2}\n',
    "jsonl"
  )
  expect(
    Array.from(container.querySelectorAll("details"), (row) => row.textContent)
  ).toEqual(['{"value": "a, ] \\"b"}', '{"value": 2}'])
})

test.each([
  ["json", '{"bad": <img src=x>}'],
  ["jsonl", '{}\n{"bad":'],
  ["json", "[".repeat(80) + "]".repeat(80)],
  ["json", JSON.stringify(Array(7000).fill(1))],
  ["py", "#".repeat(50_001)],
  ["js", "\n".repeat(5000)],
])(
  "falls back to complete plain text for malformed or excessive %s",
  async (format, source) => {
    const { container } = await preview(source, format)
    expect(container.textContent).toBe(source)
    expect(container.querySelector("img,details,ol")).toBeNull()
  }
)

test("rejects non-UTF-8 content", async () => {
  const container = document.createElement("div")
  await expect(
    openText(container, new Uint8Array([255]).buffer, "log")
  ).rejects.toThrow()
  expect(container.childElementCount).toBe(0)
})

test("does not treat unrecognized formats as text", async () => {
  await expect(preview("data", "bin")).rejects.toThrow()
})
