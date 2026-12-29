"use client"

import * as React from "react"

import { useLanguage } from "@/contexts/language-provider"
import { confirmPasswordReset } from "@/lib/api/auth"
import { getErrorMessage } from "@/lib/errors"
import { NewPasswordFields, useNewPassword } from "./new-password-fields"
import { PasswordResetCard } from "./password-reset-card"

/**
 * Renders the public password-reset form for a one-time email token.
 *
 * @param token - The password-reset token supplied by the route
 */
export function ResetPasswordPage({ token }: { token: string }) {
  const { t } = useLanguage()
  const [error, setError] = React.useState<string | null>(null)
  const password = useNewPassword(() => setError(null))
  const [isSubmitting, setIsSubmitting] = React.useState(false)
  const [isReset, setIsReset] = React.useState(false)

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (isSubmitting || password.validate()) return

    setIsSubmitting(true)
    setError(null)
    try {
      await confirmPasswordReset(token, password.password)
      password.reset()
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
      error={password.error ? null : error}
      onSubmit={submit}
    >
      <NewPasswordFields state={password} disabled={isSubmitting} />
    </PasswordResetCard>
  )
}
