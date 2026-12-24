/* @jsxImportSource react */
import { afterEach, expect, mock, spyOn, test } from "bun:test"

import { openImage } from "@/components/agents/artifacts/preview-runtime/image"

afterEach(() => mock.restore())

// happy-dom reads image dimensions from data URLs but cannot load blob URLs.
function imageLoader(width: number, height: number) {
  const header = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB", "base64")
  header.writeUInt32BE(width, 16)
  header.writeUInt32BE(height, 20)
  const url = "data:image/png;base64," + header.toString("base64")
  const create = spyOn(URL, "createObjectURL").mockReturnValue(url)
  const revoke = spyOn(URL, "revokeObjectURL").mockImplementation(() => {})
  return { create, revoke, url }
}

const bytes = (source: string) => new TextEncoder().encode(source).buffer

test.each([
  ["png", "image/png"],
  ["jpg", "image/jpeg"],
  ["gif", "image/gif"],
  ["webp", "image/webp"],
  ["svg", "image/svg+xml"],
] as const)(
  "fits, zooms and releases %s in an image context",
  async (format, mime) => {
    const { create, revoke, url } = imageLoader(800, 600)
    const container = document.createElement("main")
    Object.defineProperties(container, {
      clientWidth: { value: 432 },
      clientHeight: { value: 182, configurable: true },
    })
    const source = "<svg><script>window.active = true</script></svg>"
    const viewer = await openImage(container, bytes(source), format)
    const blob = create.mock.calls[0][0] as Blob
    expect(blob.type).toBe(mime)
    expect(await blob.text()).toBe(source)
    expect(container.querySelector("script,svg,object,iframe")).toBeNull()
    const image = container.querySelector("img")!
    expect(image.getAttribute("src")).toBe(url)
    viewer.render({ page: 1, sheet: 0, zoom: 1 })
    expect(image.style.width).toBe("200px")
    Object.defineProperty(container, "clientHeight", { value: 632 })
    viewer.render({ page: 1, sheet: 0, zoom: 1.5 })
    expect(image.style.width).toBe("600px")
    expect(revoke).not.toHaveBeenCalled()
    viewer.destroy()
    expect(container.childElementCount).toBe(0)
    expect(container.style.display).toBe("")
    expect(revoke).toHaveBeenCalledWith(url)
  }
)

test("renders Mermaid into a local image with no font requests", async () => {
  const { create } = imageLoader(250, 150)
  const container = document.createElement("main")
  const viewer = await openImage(
    container,
    bytes("flowchart LR\nStart --> Done"),
    "mmd"
  )
  const blob = create.mock.calls[0][0] as Blob
  const svg = await blob.text()
  expect(blob.type).toBe("image/svg+xml")
  expect(svg).toContain("<svg")
  expect(svg).toContain("Start")
  expect(svg).not.toContain("@import")
  expect(container.querySelector("svg")).toBeNull()
  viewer.destroy()
})

test("rejects invalid and excessive diagrams before creating a URL", async () => {
  const { create } = imageLoader(100, 100)
  const container = document.createElement("main")
  for (const source of ["invalid", "x".repeat(50_001), "A-->B\n".repeat(501)])
    await expect(openImage(container, bytes(source), "mmd")).rejects.toThrow()
  expect(create).not.toHaveBeenCalled()
})

test("releases the URL when the image is too large or fails to load", async () => {
  const { create, revoke, url } = imageLoader(5000, 5000)
  const container = document.createElement("main")
  await expect(openImage(container, bytes("x"), "png")).rejects.toThrow()
  expect(revoke).toHaveBeenCalledWith(url)
  create.mockReturnValue("http://[")
  await expect(openImage(container, bytes("x"), "png")).rejects.toThrow()
  expect(revoke).toHaveBeenCalledTimes(2)
  expect(container.childElementCount).toBe(0)
})
