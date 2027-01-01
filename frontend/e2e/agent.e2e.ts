import { readFile } from "node:fs/promises"
import { expect, test, type Page } from "@playwright/test"
import JSZip from "jszip"

import {
  button,
  chat,
  createAgent,
  openChat,
  publishPrivately,
  signIn,
} from "./helpers"

test.beforeEach(async ({ page }) => signIn(page, "author"))

test("an author saves instructions and reopens the draft", async ({ page }) => {
  await createAgent(page, "Draft instructions")
  await button(page, "设置").click()
  const instructions = page.getByLabel("系统提示词", { exact: true })
  await instructions.fill("Cite the quarterly source.")
  await button(page, "保存").click()
  await expect(button(page, "保存")).toBeDisabled()
  await page.reload()
  await expect(instructions).toHaveValue("Cite the quarterly source.")
})

test("a member cannot widen private publication to the workspace", async ({
  page,
}) => {
  await createAgent(page, "Scope selection")
  await button(page, "发布").click()
  await expect(page.getByRole("radio", { name: "工作空间" })).toBeDisabled()
  await button(page, "取消").click()
  await expect(button(page, "发布")).toBeEnabled()
})

test("a draft can be debugged without publishing", async ({ page }) => {
  await createAgent(page, "Unpublished assistant")
  await button(page, "设置").click()
  await page.getByLabel("向 Agent 提问").fill("Draft check")
  await button(page, "发送问题").click()
  await expect(page.getByRole("article")).toContainText("Completed.", {
    timeout: 15_000,
  })
  await expect(button(page, "发布")).toBeEnabled()
})

test("private chat survives reload and starts an independent conversation", async ({
  page,
}) => {
  await createAgent(page, "Chat history")
  await openChat(page)
  await chat(page, "First planning session")
  await expect(page).toHaveURL(/conversation_id=/)
  const first = page.url()
  await page.reload()
  await expect(page.getByRole("article")).toContainText(
    "First planning session"
  )
  await button(page, "新建对话").first().click()
  await expect(page.getByRole("article")).toHaveCount(0)
  await chat(page, "Separate planning session")
  await expect(page).not.toHaveURL(first)
  await page.goto(first)
  await expect(page.getByRole("article")).toContainText(
    "First planning session"
  )
  await expect(page.getByRole("article")).not.toContainText(
    "Separate planning session"
  )
})

test("a different member cannot read private chat history", async ({
  page,
  browser,
}) => {
  await createAgent(page, "Author only")
  await openChat(page)
  await chat(page, "Private meeting summary")
  const other = await browser.newPage()
  try {
    await signIn(other, "reader")
    const denied = other.waitForResponse(
      (r) =>
        r.url().includes("/api/v1/public/") && [403, 404].includes(r.status())
    )
    await other.goto(page.url())
    await denied
    await expect(other.getByRole("article")).toHaveCount(0)
    await expect(other.getByText("Private meeting summary")).toHaveCount(0)
  } finally {
    await other.close()
  }
})

async function downloadSlide(page: Page, index: number, title: string) {
  const turn = page.getByRole("article").nth(index)
  const pending = page.waitForEvent("download")
  await turn.getByRole("link", { name: "下载原文" }).click()
  const file = await pending
  expect(file.suggestedFilename()).toBe("quarter.pptx")
  const bytes = await readFile(await file.path())
  const zip = await JSZip.loadAsync(bytes, { checkCRC32: true })
  const slide = await zip.file("ppt/slides/slide1.xml")?.async("text")
  expect(slide).toContain(">" + title + "<")
  expect(slide).toContain("Browser fixture")
  return bytes
}

test("preview, revise and re-download both immutable PowerPoint versions", async ({
  page,
}, testInfo) => {
  await createAgent(page, "File delivery")
  await openChat(page)
  await chat(page, "Create the quarterly presentation")
  await button(page, "预览文件：quarter.pptx").click()
  const preview = page.getByRole("complementary", {
    name: "文件预览：quarter.pptx",
  })
  const frame = preview.locator("iframe")
  await expect(frame).toHaveAttribute("sandbox", /allow-scripts/)
  await expect(frame).not.toHaveAttribute("sandbox", /allow-same-origin/)
  await expect(frame.contentFrame().getByText("Quarterly report")).toBeVisible()
  const capture = () => frame.screenshot({ animations: "disabled" })
  const original = await capture()
  await preview.getByRole("button", { name: "关闭" }).click()
  const first = await downloadSlide(page, 0, "Quarterly report")
  await chat(page, "Update the quarterly presentation")
  const updated = await downloadSlide(page, 1, "Updated quarterly report")
  expect(updated.equals(first)).toBe(false)
  await page.reload()
  expect((await downloadSlide(page, 0, "Quarterly report")).equals(first)).toBe(
    true
  )
  expect(
    (await downloadSlide(page, 1, "Updated quarterly report")).equals(updated)
  ).toBe(true)
  await page
    .getByRole("article")
    .first()
    .getByRole("button", { name: "预览文件：quarter.pptx" })
    .click()
  await expect(frame.contentFrame().getByText("Quarterly report")).toBeVisible()
  try {
    await expect.poll(async () => (await capture()).equals(original)).toBe(true)
  } catch (error) {
    await testInfo.attach("original-preview", { body: original, contentType: "image/png" })
    await testInfo.attach("reopened-preview", { body: await capture(), contentType: "image/png" })
    throw error
  }
})

test("a private Agent can be scheduled, paused and resumed", async ({
  page,
}) => {
  const agent = await createAgent(page, "Scheduled assistant")
  const schedule = "Review " + agent
  await publishPrivately(page)
  await page.goto("/app/automations")
  await button(page, "创建自动化").click()
  await page.getByRole("textbox", { name: "名称", exact: true }).fill(schedule)
  await button(page, "选择目标应用").click()
  await page.getByRole("menuitem", { name: agent }).click()
  await page.getByLabel("任务提示词").fill("Prepare daily notes")
  await button(page, "创建").click()
  await expect(page.getByRole("heading", { name: schedule })).toBeVisible()
  const card = page.getByRole("article", { name: schedule })
  const pause = card.getByRole("button", { name: "暂停" })
  const resume = card.getByRole("button", { name: "恢复" })
  await pause.click()
  await expect(resume).toBeVisible()
  await page.reload()
  await resume.click()
  await expect(pause).toBeVisible()
})
