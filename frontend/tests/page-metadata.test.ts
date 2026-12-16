import { expect, test } from "bun:test"
import { pageLabel } from "@/components/app/page-metadata"

test("maps routes to localizable labels without displaying URL parameters", () => {
  expect(pageLabel("/app/apps")).toBe("应用")
  expect(pageLabel("/app/apps/example/logs")).toBe("对话日志")
  expect(pageLabel("/app/knowledge/demo/documents/private")).toBe("文档")
  expect(pageLabel("/app/knowledge/demo/upload/segment")).toBe("分段")
  expect(pageLabel("/app/automations/example")).toBe("自动化详情")
  expect(pageLabel("/system/users")).toBe("用户管理")
  expect(pageLabel("/chat/example")).toBe("应用对话")
  expect(pageLabel("/agent-api/example/docs")).toBe("Agent API 文档")
  expect(pageLabel("/invite/private")).toBe("接受工作空间邀请")
  expect(pageLabel("/reset-password/private")).toBe("重置密码")
  expect(pageLabel("/unknown")).toBeUndefined()
})
