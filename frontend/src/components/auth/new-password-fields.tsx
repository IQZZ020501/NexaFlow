"use client"

import * as React from "react"

import { Field, FieldDescription, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { useLanguage } from "@/contexts/language-provider"
import { getNewPasswordError } from "@/lib/password"

export function useNewPassword(onEdit?: () => void) {
  const { t } = useLanguage()
  const [password, setPassword] = React.useState("")
  const [confirmation, setConfirmation] = React.useState("")
  const [checked, setChecked] = React.useState<"password" | "both" | null>(null)
  const passwordRef = React.useRef<HTMLInputElement>(null)
  const confirmRef = React.useRef<HTMLInputElement>(null)
  const mismatch = checked === "both" && password !== confirmation
  const error = checked
    ? getNewPasswordError(password, mismatch ? confirmation : password, t)
    : null

  function validate() {
    setChecked("both")
    const message = getNewPasswordError(password, confirmation, t)
    if (message) {
      const field = password !== confirmation ? confirmRef : passwordRef
      field.current?.focus()
    }
    return message
  }

  function reset() {
    setChecked(null)
    setPassword("")
    setConfirmation("")
  }

  return {
    password,
    confirmation,
    passwordRef,
    confirmRef,
    error,
    mismatch,
    validate,
    reset,
    setPassword(value: string) {
      setPassword(value)
      onEdit?.()
    },
    setConfirmation(value: string) {
      setConfirmation(value)
      onEdit?.()
    },
    checkPassword: () => setChecked((value) => value ?? "password"),
    checkBoth: () => setChecked("both"),
  }
}

export function NewPasswordFields({
  state,
  disabled,
}: {
  state: ReturnType<typeof useNewPassword>
  disabled: boolean
}) {
  const { t } = useLanguage()
  const id = React.useId()
  const errorId = id + "-error"
  const invalid = Boolean(state.error) && !state.mismatch
  const feedback = state.error && (
    <p id={errorId} role="alert" className="text-sm text-destructive">
      {state.error}
    </p>
  )

  return (
    <>
      <Field>
        <FieldLabel htmlFor={id}>{t("新密码")}</FieldLabel>
        <Input
          ref={state.passwordRef}
          id={id}
          type="password"
          autoComplete="new-password"
          minLength={6}
          value={state.password}
          onChange={(event) => state.setPassword(event.target.value)}
          onBlur={state.checkPassword}
          aria-invalid={invalid}
          aria-describedby={invalid ? errorId : id + "-hint"}
          required
          disabled={disabled}
        />
        {invalid ? feedback : (
          <FieldDescription id={id + "-hint"}>
            {t("至少 6 位，并且包含一个大写字母")}
          </FieldDescription>
        )}
      </Field>
      <Field>
        <FieldLabel htmlFor={id + "-confirm"}>{t("确认密码")}</FieldLabel>
        <Input
          ref={state.confirmRef}
          id={id + "-confirm"}
          type="password"
          autoComplete="new-password"
          minLength={6}
          value={state.confirmation}
          onChange={(event) => state.setConfirmation(event.target.value)}
          onBlur={state.checkBoth}
          aria-invalid={state.mismatch}
          aria-describedby={state.mismatch ? errorId : undefined}
          required
          disabled={disabled}
        />
        {state.mismatch && feedback}
      </Field>
    </>
  )
}
