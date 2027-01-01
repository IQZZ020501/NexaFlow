import { randomUUID } from "node:crypto"
import { expect, type Page } from "@playwright/test"

type Account = "author" | "editor" | "reader" | "manager" | "owner"

export function button(page: Page, name: string) {
  return page.getByRole("button", { name, exact: true })
}

export async function signIn(page: Page, account: Account) {
  await page.goto("/login")
  await page.getByLabel("用户名或邮箱").fill("browser-" + account)
  await page
    .getByLabel("密码", { exact: true })
    .fill("Browser-Member-Test-1234!")
  await button(page, "登录").click()
  await page.waitForURL("/app/apps")
  await expect(
    page.getByRole("button", { name: /切换工作空间.*Browser Workspace/ })
  ).toBeVisible()
}

export async function createAgent(page: Page, name: string) {
  name += " " + randomUUID().slice(0, 8)
  await button(page, "新建应用").first().click()
  const dialog = page.getByRole("dialog")
  await dialog.getByRole("button", { name: /^Agent/ }).click()
  await dialog.getByLabel("Agent 名称").fill(name)
  await expect(dialog.getByLabel("选择模型")).toContainText("Browser Model")
  await dialog.getByRole("button", { name: "新建应用" }).click()
  await page.waitForURL(/\/app\/apps\/[^/]+$/)
  await expect(page.getByRole("heading", { name, exact: true })).toBeVisible()
  return name
}

export async function publishPrivately(page: Page) {
  await button(page, "发布").click()
  await expect(page.getByRole("radio", { name: "私有" })).toBeChecked()
  await button(page, "确认发布").click()
  await expect(button(page, "发布设置")).toBeVisible()
}

export async function openChat(page: Page) {
  await publishPrivately(page)
  const link = page.getByRole("link", { name: "打开链接" })
  await expect(link).toHaveAttribute("href", /^\/chat\//)
  await page.goto((await link.getAttribute("href"))!)
}

export async function chat(page: Page, goal: string) {
  await page.getByRole("textbox", { name: "请输入问题" }).fill(goal)
  await button(page, "发送问题").click()
  await expect(
    page.getByRole("article").filter({ hasText: goal }).last()
  ).toContainText("Completed.", { timeout: 15_000 })
}
