import { randomUUID } from "node:crypto"
import { expect, test, type Page } from "@playwright/test"

import { button, signIn } from "./helpers"

test("logging out prevents opening a protected URL again", async ({ page }) => {
  await signIn(page, "manager")
  await button(page, "打开用户菜单").click()
  await page.getByRole("menuitem", { name: "退出登录" }).click()
  await expect(page).toHaveURL(/\/login/)
  await page.goto("/app/apps")
  await expect(button(page, "登录")).toBeVisible()
  await expect(button(page, "打开用户菜单")).toHaveCount(0)
})

test("message center links to the inbox and disables read-all when empty", async ({
  page,
}) => {
  await signIn(page, "manager")
  await button(page, "打开消息中心").click()
  await page.getByRole("menuitem", { name: "查看全部消息" }).click()
  await expect(page).toHaveURL(/\/app\/messages$/)
  await expect(page.getByRole("heading", { name: "暂无消息" })).toBeVisible()
  await expect(button(page, "全部标为已读")).toBeDisabled()
})

test("switching locale changes navigation and persists after reload", async ({
  page,
}) => {
  await signIn(page, "manager")
  await button(page, "切换语言，当前为 简体中文").click()
  await page.getByRole("menuitem", { name: "English" }).click()
  await expect(page.locator("html")).toHaveAttribute("lang", "en")
  await page.reload()
  await expect(page.getByRole("link", { name: "Knowledge" })).toBeVisible()
  await page.getByRole("link", { name: "Models" }).click()
  await expect(
    page.getByRole("heading", { name: "Models", exact: true })
  ).toBeVisible()
})

test("palette and density preferences persist independently", async ({
  page,
}) => {
  await signIn(page, "reader")
  await button(page, "切换主题，当前为 系统").click()
  await page.getByText("森林", { exact: true }).click()
  await page
    .getByRole("radiogroup", { name: "密度" })
    .getByText("紧凑", { exact: true })
    .click()
  await page.reload()
  await button(page, "切换主题，当前为 系统").click()
  await expect(page.getByRole("radio", { name: "森林" })).toBeChecked()
  await expect(
    page
      .getByRole("radiogroup", { name: "密度" })
      .getByRole("radio", { name: "紧凑" })
  ).toBeChecked()
})

async function folder(page: Page) {
  const name = "Review " + randomUUID().slice(0, 8)
  await button(page, "新建子文件夹").first().click()
  await page.getByLabel("文件夹名称").fill(name)
  await button(page, "保存").click()
  await expect(button(page, name)).toBeVisible()
  return name
}

test("renaming an application folder keeps it after reload", async ({
  page,
}) => {
  await signIn(page, "manager")
  const name = await folder(page)
  await button(page, "管理文件夹 " + name).click()
  await page.getByRole("menuitem", { name: "重命名" }).click()
  await page.getByLabel("文件夹名称").fill(name + " v2")
  await button(page, "保存").click()
  await expect(button(page, name + " v2")).toBeVisible()
  await page.reload()
  await expect(button(page, name + " v2")).toBeVisible()
  await expect(button(page, name)).toHaveCount(0)
})

test("personal app folders stay out of the model collection", async ({
  page,
}) => {
  await signIn(page, "manager")
  const name = await folder(page)
  await page.getByRole("link", { name: "模型", exact: true }).click()
  await expect(
    page.getByRole("heading", { name: "Browser Model" })
  ).toBeVisible()
  await expect(button(page, name)).toHaveCount(0)
  await page.goto("/app/apps")
  await expect(button(page, name)).toBeVisible()
})

test("a member entering the administration URL gets only permitted tabs", async ({
  page,
}) => {
  await signIn(page, "reader")
  await page.goto("/system/workspaces")
  await expect(page).toHaveURL(/\/system\/teams$/)
  await expect(page.getByRole("tab", { name: "团队" })).toBeVisible()
  await expect(
    page.getByRole("tab", { name: /工作空间|用户管理|审计日志/ })
  ).toHaveCount(0)
  await expect(button(page, "新建团队")).toHaveCount(0)
})

test("workspace admins can manage members but cannot remove themselves", async ({
  page,
}) => {
  await signIn(page, "owner")
  await page.goto("/system/workspaces")
  await button(page, "管理工作空间成员").click()
  const dialog = page.getByRole("dialog")
  await expect(dialog).toContainText("browser-reader@example.invalid")
  const owner = dialog
    .getByText("Browser Owner", { exact: true })
    .locator("../..")
  await expect(owner.getByRole("button", { name: "移除成员" })).toBeDisabled()
})

test("a workspace admin can search by email and clear the user filter", async ({
  page,
}) => {
  await signIn(page, "owner")
  await page.goto("/system/users")
  const filter = page.getByRole("textbox", { name: "搜索姓名、账号、邮箱" })
  await expect(page.getByRole("row", { name: /Browser Reader/ })).toBeVisible()
  await filter.fill("browser-author@example.invalid")
  await expect(page.getByRole("row", { name: /Browser Reader/ })).toHaveCount(0)
  await expect(page.getByRole("row", { name: /Browser Author/ })).toBeVisible()
  await filter.clear()
  await expect(page.getByRole("row", { name: /Browser Reader/ })).toBeVisible()
})

test("creating a team requires an administrator and records the action", async ({
  page,
}) => {
  await signIn(page, "owner")
  await page.goto("/system/teams")
  await button(page, "新建团队").click()
  const name = "QA " + randomUUID().slice(0, 8)
  await page.getByRole("textbox", { name: "名称" }).fill(name)
  await expect(button(page, "新建")).toBeDisabled()
  await button(page, "团队管理员 选择团队管理员").click()
  await page.getByRole("menuitem", { name: /Browser Owner/ }).click()
  await button(page, "新建").click()
  await expect(page.getByText(name, { exact: true }).first()).toBeVisible()
  await page.getByRole("tab", { name: "审计日志" }).click()
  const entry = page.getByRole("row").filter({ hasText: name }).first()
  await expect(entry).toContainText("Browser Owner")
  await expect(entry).toContainText("团队")
})
