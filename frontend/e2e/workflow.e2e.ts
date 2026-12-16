import { expect, test } from "@playwright/test"

test("a member creates and runs a workflow with a shared model", async ({ page }) => {
  await page.goto("/login")
  await page.getByLabel("用户名或邮箱").fill("browser-member")
  await page.getByLabel("密码", { exact: true }).fill("Browser-Member-Test-1234!")
  await page.getByRole("button", { name: "登录", exact: true }).click()
  await page.waitForURL("/app/apps")

  await page.getByRole("button", { name: "新建应用" }).first().click()
  const dialog = page.getByRole("dialog")
  await dialog.getByRole("button", { name: "工作流" }).click()
  await dialog.getByText("AI 问答", { exact: true }).click()
  await dialog.getByLabel("工作流名称").fill("Browser Workflow")
  await expect(dialog.getByLabel("选择模型")).toContainText("Browser Model")
  await dialog.getByRole("button", { name: "创建并进入画布" }).click()
  await page.waitForURL("/workflow/*")

  await page.getByRole("button", { name: "试运行" }).click()
  await page.getByRole("textbox", { name: "请输入问题" }).fill("How is the workflow?")
  await page.getByRole("button", { name: "发送问题" }).click()
  const result = page.getByRole("article").filter({ hasText: "运行成功" })
  await expect(result.getByText("Completed.", { exact: true })).toBeVisible()
})
