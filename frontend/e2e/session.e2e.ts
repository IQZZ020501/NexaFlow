import { expect, test } from "@playwright/test"

test("signs in, changes the bootstrap password, and restores the session", async ({ page }) => {
  await page.goto("/login")
  await page.getByLabel("用户名或邮箱").fill("browser-admin")
  await page.getByLabel("密码", { exact: true }).fill("Browser-Initial-Test-1234!")
  const signedIn = page.waitForResponse(
    (response) => new URL(response.url()).pathname === "/api/v1/auth/login",
  )
  await page.getByRole("button", { name: "登录", exact: true }).click()
  expect((await signedIn).status()).toBe(200)
  const passwordChange = page.getByRole("dialog")
  await expect(passwordChange).toBeVisible()
  await passwordChange.getByLabel("当前密码").fill("Browser-Initial-Test-1234!")
  await passwordChange.getByLabel("新密码", { exact: true }).fill("Browser-Changed-Test-5678!")
  await passwordChange.getByLabel("确认密码").fill("Browser-Changed-Test-5678!")
  await passwordChange.getByRole("button", { name: "保存", exact: true }).click()
  await expect(page).toHaveURL(/\/app(?:\/|$)/)
  await expect(passwordChange).toHaveCount(0)
  const createApp = page.getByRole("button", { name: "新建应用" }).first()
  await expect(createApp).toBeEnabled()

  const refreshed = page.waitForResponse(
    (response) => new URL(response.url()).pathname === "/api/v1/auth/refresh",
  )
  await page.reload()
  const response = await refreshed
  expect(response.status()).toBe(200)
  expect(await response.headerValue("set-cookie")).toContain("HttpOnly")
  await expect(page).toHaveURL(/\/app(?:\/|$)/)
  await expect(createApp).toBeEnabled()
})
