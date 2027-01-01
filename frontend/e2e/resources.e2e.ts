import { randomUUID } from "node:crypto"
import { expect, test, type Page } from "@playwright/test"

import { button, signIn } from "./helpers"

const unique = (base: string) => base + " " + randomUUID().slice(0, 8)

async function knowledge(page: Page) {
  await signIn(page, "editor")
  await page.goto("/app/knowledge")
  await button(page, "新建知识库").click()
  const dialog = page.getByRole("dialog")
  const name = unique("Research")
  await dialog.getByLabel("知识库名称").fill(name)
  await button(page, "选择 Embedding 模型").click()
  await page.getByText("Browser Embedding", { exact: true }).click()
  await dialog.getByRole("button", { name: "新建知识库" }).click()
  await page.getByRole("heading", { name, exact: true }).click()
  await expect(button(page, "上传文档")).toBeEnabled()
}

async function upload(page: Page) {
  await knowledge(page)
  await button(page, "上传文档").click()
  const chooser = page.waitForEvent("filechooser")
  await button(page, "选择文件").click()
  await (
    await chooser
  ).setFiles({
    name: "route.md",
    mimeType: "text/markdown",
    buffer: Buffer.from("# 交付\n\n苏州仓交付 42 件。"),
  })
  await button(page, "快速导入").click()
  const row = page.getByRole("listitem").filter({ hasText: "route.md" })
  await expect(row).toContainText(/已向量化|可检索/, { timeout: 15_000 })
  return row
}

test("imported Markdown keeps both its source and indexed chunks", async ({
  page,
}) => {
  await upload(page)
  await button(page, "route.md").click()
  await expect(page.getByRole("heading", { name: "route.md" })).toBeVisible()
  await expect(
    page.getByText("苏州仓交付 42 件。", { exact: true })
  ).toBeVisible()
  await button(page, "检索分段").click()
  await expect(page.getByText(/苏州仓交付 42 件/).first()).toBeVisible()
})

test("disabling a document removes it from the searchable filter", async ({
  page,
}) => {
  await upload(page)
  await page.getByRole("switch", { name: "停用 route.md" }).click()
  await expect(
    page.getByRole("switch", { name: "启用 route.md" })
  ).not.toBeChecked()
  await button(page, "可检索").click()
  await expect(button(page, "route.md")).toHaveCount(0)
  await button(page, "已停用").click()
  await expect(button(page, "route.md")).toBeVisible()
})

test("new knowledge folders survive navigation", async ({ page }) => {
  await knowledge(page)
  await button(page, "新建文件夹").click()
  await page.getByRole("dialog").getByRole("textbox").fill("Financial reports")
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "新建文件夹" })
    .click()
  await expect(
    page.getByText("Financial reports", { exact: true })
  ).toBeVisible()
  await page.reload()
  await button(page, "文件夹").click()
  await expect(
    page.getByText("Financial reports", { exact: true })
  ).toBeVisible()
})

test("a shared model displays only its credential suffix", async ({ page }) => {
  await signIn(page, "manager")
  await page.goto("/app/models")
  await expect(
    page.getByRole("heading", { name: "Browser Model" })
  ).toBeVisible()
  await expect(
    page.getByText("****1234", { exact: true }).first()
  ).toBeVisible()
  await expect(page.getByRole("main")).not.toContainText("sk-agent-test-1234")
  await button(page, "模型范围").click()
  await page.getByRole("menuitem", { name: "我的模型" }).click()
  await expect(
    page.getByRole("heading", { name: "Browser Model" })
  ).toHaveCount(0)
})

test("personal model registration rejects a private endpoint", async ({
  page,
}) => {
  await signIn(page, "manager")
  await page.goto("/app/models")
  const shared = page.getByRole("heading", { name: "Browser Model" })
  await expect(shared).toBeVisible()
  const url = await page
    .getByText(/^http:\/\/127\.0\.0\.1:\d+$/)
    .first()
    .innerText()
  await button(page, "接入模型").click()
  await page.getByRole("button", { name: /自定义 OpenAI/ }).click()
  const dialog = page.getByRole("dialog")
  const name = unique("Personal")
  await dialog.getByRole("textbox", { name: "名称", exact: true }).fill(name)
  await dialog
    .getByRole("textbox", { name: "基础模型", exact: true })
    .fill("test-chat")
  await dialog.getByLabel("API URL").fill(url)
  await dialog
    .getByLabel("API Key", { exact: true })
    .fill("sk-browser-fixture-5678")
  await dialog.getByRole("button", { name: "接入模型" }).click()
  await expect(dialog.getByRole("alert")).toContainText("仅支持公网地址")
  await button(page, "取消").click()
  await expect(page.getByRole("heading", { name })).toHaveCount(0)
})

test("model search distinguishes chat and embedding models", async ({
  page,
}) => {
  await signIn(page, "manager")
  await page.goto("/app/models")
  const filter = page.getByPlaceholder(/搜索模型/)
  await filter.fill("Embedding")
  await expect(
    page.getByRole("heading", { name: "Browser Embedding" })
  ).toBeVisible()
  await expect(
    page.getByRole("heading", { name: "Browser Model" })
  ).toHaveCount(0)
  await filter.clear()
  await expect(
    page.getByRole("heading", { name: "Browser Model" })
  ).toBeVisible()
})

test("an MCP connection needs an endpoint and preserves the transport choice", async ({
  page,
}) => {
  await signIn(page, "reader")
  await page.goto("/app/tools")
  await button(page, "MCP").click()
  await expect(page).toHaveURL(/tab=mcp/)
  await button(page, "添加 MCP Server").click()
  const dialog = page.getByRole("dialog")
  await expect(
    dialog.getByRole("radio", { name: /Streamable HTTP/ })
  ).toBeChecked()
  await dialog.getByRole("radio", { name: /SSE/ }).click()
  await dialog.getByLabel("名称", { exact: true }).fill("Report reader")
  await expect(
    dialog.getByRole("button", { name: "添加 MCP Server" })
  ).toBeDisabled()
  await dialog.getByLabel("MCP 地址").fill("https://example.invalid/sse")
  await expect(dialog.getByRole("radio", { name: /SSE/ })).toBeChecked()
  await expect(
    dialog.getByRole("button", { name: "添加 MCP Server" })
  ).toBeEnabled()
  await button(page, "取消").click()
  await expect(page.getByText("还没有工具")).toBeVisible()
})

test("integration search filters available providers without connecting", async ({
  page,
}) => {
  await signIn(page, "reader")
  await page.goto("/app/tools")
  await page.getByRole("link", { name: "集成" }).click()
  await page.getByRole("searchbox", { name: "搜索集成" }).fill("飞书")
  await expect(page.getByRole("article", { name: "飞书" })).toContainText(
    "未安装"
  )
  await expect(page.getByRole("article", { name: "邮箱" })).toHaveCount(0)
})

test("the built-in PPT guide documents the data check and cannot be edited", async ({
  page,
}) => {
  await signIn(page, "reader")
  await page.goto("/app/tools")
  await page.getByRole("heading", { name: "生成 PPT" }).click()
  const guide = page.getByRole("dialog")
  await expect(guide).toContainText("Use one dataset")
  await expect(guide).toContainText("inspect_deck.py")
  await expect(guide.getByRole("button", { name: "保存并发布" })).toHaveCount(0)
})

for (const publish of [false, true]) {
  test(
    "a custom skill can be " + (publish ? "published" : "saved as a draft"),
    async ({ page }) => {
      await signIn(page, "editor")
      await page.goto("/app/tools")
      await button(page, "新建技能").click()
      const dialog = page.getByRole("dialog")
      const name = unique("Release review")
      await dialog.getByLabel("显示名称").fill(name)
      await dialog.getByLabel("描述", { exact: true }).fill("Check a report.")
      await dialog.getByLabel("技能指令").fill("Check all sources.")
      await button(page, publish ? "保存并发布" : "保存草稿").click()
      const card = page.getByRole("button", { name, exact: true })
      await expect(card).toContainText(publish ? "已发布" : "草稿")
      await page.reload()
      await expect(card).toContainText(publish ? "已发布" : "草稿")
    }
  )
}
