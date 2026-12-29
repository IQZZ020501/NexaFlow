import type { AccessToken } from "@/lib/api-client"
import * as React from "react"
import { LoaderCircleIcon } from "lucide-react"
import { useLanguage } from "@/contexts/language-provider"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  Field,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { changePassword, login } from "@/lib/api/auth"
import { getErrorMessage } from "@/lib/errors"
import type { AppNotification } from "@/lib/notifications"
import { NewPasswordFields, useNewPassword } from "./new-password-fields"

type ChangePasswordForm = {
  username: string
  currentPassword: string
}

/**
 * Renders a dialog for changing a user's password.
 *
 * @param token - Access token used to authenticate the password change.
 * @param canDismiss - Whether the dialog can be dismissed by the user.
 * @param requireCurrentPassword - Whether to require the user's current password.
 * @param onNotify - Handles validation and password-change error notifications.
 * @param onChanged - Called after the password is changed successfully.
 */
export function ChangePasswordDialog({
  open,
  token,
  title,
  description,
  canDismiss = false,
  requireCurrentPassword = false,
  onOpenChange,
  onNotify,
  onChanged,
}: {
  open: boolean
  token?: AccessToken
  title?: string
  description?: string
  canDismiss?: boolean
  requireCurrentPassword?: boolean
  onOpenChange?: (open: boolean) => void
  onNotify: (kind: AppNotification["kind"], message: string) => void
  onChanged: () => void | Promise<void>
}) {
  const { t } = useLanguage()
  const [form, setForm] = React.useState<ChangePasswordForm>({
    username: "",
    currentPassword: "",
  })
  const [isSubmitting, setIsSubmitting] = React.useState(false)

  const password = useNewPassword()

  function resetForm() {
    password.reset()
    setForm({
      username: "",
      currentPassword: "",
    })
  }

  function handleOpenChange(nextOpen: boolean) {
    if (nextOpen || !canDismiss || isSubmitting) {
      return
    }

    resetForm()
    onOpenChange?.(false)
  }

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (isSubmitting) return

    if (requireCurrentPassword && !form.currentPassword) {
      onNotify("error", t("请输入当前密码"))
      return
    }

    const passwordError = password.validate()
    if (passwordError) {
      onNotify("error", passwordError)
      return
    }

    setIsSubmitting(true)
    try {
      const accessToken =
        token ?? (await login(form.username, form.currentPassword)).access_token
      await changePassword(
        accessToken,
        password.password,
        requireCurrentPassword ? form.currentPassword : undefined
      )
      resetForm()
      await onChanged()
    } catch (error) {
      onNotify("error", getErrorMessage(error, t))
    } finally {
      setIsSubmitting(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        onEscapeKeyDown={
          canDismiss ? undefined : (event) => event.preventDefault()
        }
        onPointerDownOutside={
          canDismiss ? undefined : (event) => event.preventDefault()
        }
      >
        <DialogHeader>
          <DialogTitle>{title ?? t("修改初始密码")}</DialogTitle>
          <DialogDescription>
            {description ?? t("设置新密码后继续使用 NexaFlow")}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit}>
          <FieldGroup>
            {!token ? (
              <Field>
                <FieldLabel htmlFor="changePasswordUsername">
                  {t("用户名")}
                </FieldLabel>
                <Input
                  id="changePasswordUsername"
                  autoComplete="username"
                  value={form.username}
                  onChange={(event) =>
                    setForm((current) => ({
                      ...current,
                      username: event.target.value,
                    }))
                  }
                  required
                />
              </Field>
            ) : null}
            {requireCurrentPassword ? (
              <Field>
                <FieldLabel htmlFor="currentPassword">
                  {t("当前密码")}
                </FieldLabel>
                <Input
                  id="currentPassword"
                  type="password"
                  autoComplete="current-password"
                  value={form.currentPassword}
                  onChange={(event) =>
                    setForm((current) => ({
                      ...current,
                      currentPassword: event.target.value,
                    }))
                  }
                  required
                />
              </Field>
            ) : null}
            <NewPasswordFields state={password} disabled={isSubmitting} />
          </FieldGroup>
          <DialogFooter className="pt-4">
            <Button
              className="w-full"
              disabled={isSubmitting}
              aria-busy={isSubmitting}
            >
              {isSubmitting ? (
                <LoaderCircleIcon
                  data-icon="inline-start"
                  className="animate-spin motion-reduce:animate-none"
                />
              ) : null}
              {t(isSubmitting ? "保存中" : "保存")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
