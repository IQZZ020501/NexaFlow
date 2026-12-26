/* @jsxImportSource react */
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test"

import { ChangePasswordDialog } from "@/components/auth/change-password-dialog"
import { InvitationPage } from "@/components/auth/invitation-page"
import { LoginPageContent } from "@/components/auth/login-page-content"
import { LoginScreen } from "@/components/auth/login-screen"
import {
  cleanup,
  fireEvent,
  jsonResponse,
  makeSession,
  mockNextImage,
  mockNextLink,
  mockNextNavigation,
  mockUseSession,
  renderPage,
  resetFetch,
  screen,
  waitFor,
  withFetch,
} from "./helpers/dom"

const session = makeSession()
const routerReplace = mock(() => undefined)
mockUseSession(session)
mockNextNavigation({ replace: routerReplace })
mockNextImage()
mockNextLink()

beforeEach(() => {
  Object.assign(session, makeSession())
  session.notify = mock(() => undefined)
  session.login = mock(() => undefined)
  routerReplace.mockClear()
})

afterEach(() => {
  cleanup()
  resetFetch()
})

describe("ChangePasswordDialog coverage", () => {
  test("validates current/new password, supports tokenless login+change, handles errors, and enforces canDismiss", async () => {
    const onNotify = mock(() => undefined)
    const onChanged = mock(() => undefined)
    const onOpenChange = mock(() => undefined)

    // 1. Non-dismissible without token -> username field shown, Escape prevented
    const v1 = renderPage(
      <ChangePasswordDialog
        open
        canDismiss={false}
        requireCurrentPassword
        onOpenChange={onOpenChange}
        onNotify={onNotify}
        onChanged={onChanged}
      />
    )
    const form1 = screen.getByLabelText("用户名").closest("form")!

    // Escape prevented when canDismiss=false
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" })
    expect(onOpenChange).not.toHaveBeenCalled()

    // Submit with missing currentPassword -> error
    fireEvent.submit(form1)
    expect(onNotify).toHaveBeenCalledWith("error", "请输入当前密码")

    // Fill currentPassword but mismatched newPassword -> passwordError
    fireEvent.change(screen.getByLabelText("用户名"), {
      target: { value: "alice" },
    })
    fireEvent.change(screen.getByLabelText("当前密码"), {
      target: { value: "OldPass1" },
    })
    fireEvent.change(screen.getByLabelText("新密码"), {
      target: { value: "NewPass1" },
    })
    fireEvent.change(screen.getByLabelText("确认密码"), {
      target: { value: "OtherPass1" },
    })
    fireEvent.submit(form1)
    expect(onNotify).toHaveBeenCalledTimes(2)

    // Fix confirm password, fail changePassword -> error notification
    withFetch((url) => {
      if (url.includes("/auth/login"))
        return jsonResponse({ access_token: "fresh-tok" })
      return jsonResponse({ detail: "Bad old password" }, 400)
    })
    fireEvent.change(screen.getByLabelText("确认密码"), {
      target: { value: "NewPass1" },
    })
    fireEvent.submit(form1)
    await waitFor(() => expect(onNotify).toHaveBeenCalledTimes(3))

    // Succeed login + changePassword -> calls onChanged
    withFetch((url) => {
      if (url.includes("/auth/login"))
        return jsonResponse({ access_token: "fresh-tok" })
      return new Response(null, { status: 204 })
    })
    fireEvent.submit(form1)
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1))
    v1.unmount()

    // 2. Dismissible dialog -> Escape triggers handleOpenChange(false)
    renderPage(
      <ChangePasswordDialog
        open
        token="tok"
        canDismiss
        onOpenChange={onOpenChange}
        onNotify={onNotify}
        onChanged={onChanged}
      />
    )
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" })
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })
})

describe("LoginPageContent, LoginScreen, InvitationPage coverage", () => {
  test("LoginPageContent handles enterprise error prop, connection fetch failure, auth redirect, and login callback", async () => {
    // 1. Authenticated + restored redirects immediately + enterprise error notifies
    Object.assign(
      session,
      makeSession({
        isSessionRestored: true,
        notify: session.notify,
        login: session.login,
      })
    )
    withFetch(() => Promise.reject(new Error("offline")))
    const v1 = renderPage(
      <LoginPageContent next="/app/tools" workspace="ws-1" error="identity_not_bound" />
    )
    await waitFor(() => expect(routerReplace).toHaveBeenCalledWith("/app/tools"))
    expect(session.notify).toHaveBeenCalledWith(
      "error",
      "企业身份尚未绑定，请联系系统管理员"
    )
    v1.unmount()

    // 2. Unauthenticated submits login -> calls session.login and router.replace
    Object.assign(
      session,
      makeSession({
        token: "",
        me: null,
        isSessionRestored: true,
        notify: session.notify,
        login: session.login,
      })
    )
    routerReplace.mockClear()
    withFetch((url) => {
      if (url.includes("/auth/enterprise/connections"))
        return jsonResponse({ connections: [] })
      if (url.includes("/auth/login"))
        return jsonResponse({
          access_token: "tok-new",
          must_change_password: false,
          expires_in: 3600,
        })
      return jsonResponse({})
    })
    renderPage(<LoginPageContent next="/app/models" error="unknown_code" />)
    expect(session.notify).toHaveBeenCalledWith(
      "error",
      "企业登录失败，请重新尝试"
    )
    fireEvent.change(screen.getByLabelText("用户名或邮箱"), {
      target: { value: "admin" },
    })
    fireEvent.change(screen.getByLabelText("密码"), {
      target: { value: "Secret123" },
    })
    fireEvent.submit(screen.getByLabelText("用户名或邮箱").closest("form")!)
    await waitFor(() =>
      expect(session.login).toHaveBeenCalledWith("tok-new", false, 3600)
    )
    expect(routerReplace).toHaveBeenCalledWith("/app/models")
  })

  test("LoginScreen ignores unsafe enterprise connection start_url", () => {
    renderPage(
      <LoginScreen
        onLogin={() => undefined}
        onNotify={() => undefined}
        enterpriseConnections={[
          {
            provider: "feishu",
            name: "Bad",
            start_url: "javascript:alert(1)",
          },
          {
            provider: "dingtalk",
            name: "Good",
            start_url: "/api/v1/auth/enterprise/dingtalk/start",
          },
        ]}
      />
    )
    expect(screen.queryByTitle("Bad")).toBeNull()
    expect(screen.getByTitle("Good")).toBeTruthy()
  })

  test("InvitationPage validates passwords, handles request errors, and accepts generic invitations", async () => {
    let fail = true
    withFetch(() =>
      fail
        ? jsonResponse({ detail: "Expired" }, 400)
        : new Response(null, { status: 204 })
    )

    renderPage(<InvitationPage token="inv-tok" generic />)
    fireEvent.change(screen.getByLabelText("账号"), { target: { value: "newu" } })
    fireEvent.change(screen.getByLabelText("邮箱"), {
      target: { value: "new@example.com" },
    })
    fireEvent.change(screen.getByLabelText("姓名"), { target: { value: "New U" } })

    // Mismatched passwords -> client validation error
    fireEvent.change(screen.getByLabelText("新密码"), {
      target: { value: "Strong1" },
    })
    fireEvent.change(screen.getByLabelText("确认密码"), {
      target: { value: "Wrong1" },
    })
    fireEvent.submit(screen.getByLabelText("新密码").closest("form")!)
    expect(screen.getByRole("alert")).toBeTruthy()

    // Matching passwords -> server fails
    fireEvent.change(screen.getByLabelText("确认密码"), {
      target: { value: "Strong1" },
    })
    fireEvent.submit(screen.getByLabelText("新密码").closest("form")!)
    await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy())

    // Server succeeds -> accepted view
    fail = false
    fireEvent.submit(screen.getByLabelText("新密码").closest("form")!)
    await screen.findByText("邀请已接受")
  })
})
