"use client"

import * as React from "react"

import { Field, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { useLanguage } from "@/contexts/language-provider"
import { requestPasswordReset } from "@/lib/api/auth"
import { getErrorMessage } from "@/lib/errors"
import { PasswordResetCard } from "./password-reset-card"

/** Renders the public form used to request a password-reset email. */
export function ForgotPasswordPage() {
  const { t } = useLanguage()
  const [email, setEmail] = React.useState("")
  const [error, setError] = React.useState<string | null>(null)
  const [invalid, setInvalid] = React.useState(false)
  const [isSubmitting, setIsSubmitting] = React.useState(false)
  const [isSubmitted, setIsSubmitted] = React.useState(false)

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (isSubmitting || !event.currentTarget.reportValidity()) return

    setIsSubmitting(true)
    setError(null)
    try {
      await requestPasswordReset(email.trim())
      setIsSubmitted(true)
    } catch (requestError) {
      setError(getErrorMessage(requestError, t))
    } finally {
      setIsSubmitting(false)
    }
  }

  return (
    <PasswordResetCard
      step="request"
      isComplete={isSubmitted}
      isSubmitting={isSubmitting}
      error={invalid ? t("邮箱格式无效") : error}
      onSubmit={submit}
    >
      <Field>
        <FieldLabel htmlFor="password-reset-email">{t("邮箱")}</FieldLabel>
        <Input
          id="password-reset-email"
          type="email"
          autoComplete="email"
          value={email}
          aria-invalid={invalid}
          aria-describedby={invalid ? "reset-error" : undefined}
          onBlur={(event) => setInvalid(event.currentTarget.validity.typeMismatch)}
          onChange={(event) => {
            setEmail(event.target.value)
            if (invalid) setInvalid(event.target.validity.typeMismatch)
            setError(null)
          }}
          maxLength={255}
          required
          disabled={isSubmitting}
        />
      </Field>
    </PasswordResetCard>
  )
}
