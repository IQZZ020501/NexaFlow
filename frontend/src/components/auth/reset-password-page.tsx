"use client"

import * as React from "react"

import { Field, FieldDescription, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { useLanguage } from "@/contexts/language-provider"
import { confirmPasswordReset } from "@/lib/api/auth"
import { getErrorMessage } from "@/lib/errors"
import { getNewPasswordError } from "@/lib/password"
import { PasswordResetCard } from "./password-reset-card"

/**
 * Renders the public password-reset form for a one-time email token.
 *
 * @param token - The password-reset token supplied by the route
 */
export function ResetPasswordPage({ token }: { token: string }) {
  const { t } = useLanguage()
  const [newPassword, setNewPassword] = React.useState("")
  const [confirmPassword, setConfirmPassword] = React.useState("")
  const [error, setError] = React.useState<string | null>(null)
  const [isSubmitting, setIsSubmitting] = React.useState(false)
  const [isReset, setIsReset] = React.useState(false)

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const passwordError = getNewPasswordError(newPassword, confirmPassword, t)
    if (passwordError) {
      setError(passwordError)
      return
    }

    setIsSubmitting(true)
    setError(null)
    try {
      await confirmPasswordReset(token, newPassword)
      setIsReset(true)
    } catch (requestError) {
      setError(getErrorMessage(requestError, t))
    } finally {
      setIsSubmitting(false)
    }
  }

  return (
    <PasswordResetCard
      step="confirm"
      isComplete={isReset}
      isSubmitting={isSubmitting}
      error={error}
      onSubmit={submit}
    >
      <Field>
        <FieldLabel htmlFor="reset-new-password">{t("新密码")}</FieldLabel>
        <Input
          id="reset-new-password"
          type="password"
          autoComplete="new-password"
          minLength={6}
          value={newPassword}
          onChange={(event) => {
            setNewPassword(event.target.value)
            setError(null)
          }}
          required
          disabled={isSubmitting}
          aria-describedby="reset-password-requirements"
        />
        <FieldDescription id="reset-password-requirements">
          {t("至少 6 位，并且包含一个大写字母")}
        </FieldDescription>
      </Field>
      <Field>
        <FieldLabel htmlFor="reset-confirm-password">
          {t("确认密码")}
        </FieldLabel>
        <Input
          id="reset-confirm-password"
          type="password"
          autoComplete="new-password"
          minLength={6}
          value={confirmPassword}
          onChange={(event) => {
            setConfirmPassword(event.target.value)
            setError(null)
          }}
          required
          disabled={isSubmitting}
        />
      </Field>
    </PasswordResetCard>
  )
}
