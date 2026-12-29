import type * as React from "react"
import Link from "next/link"
import {
  CheckCircle2Icon,
  KeyRoundIcon,
  LoaderCircleIcon,
  MailIcon,
} from "lucide-react"

import { Button } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
} from "@/components/ui/card"
import { FieldGroup } from "@/components/ui/field"
import { useLanguage } from "@/contexts/language-provider"

type PasswordResetCardProps = {
  step: "request" | "confirm"
  isComplete: boolean
  isSubmitting: boolean
  error: string | null
  onSubmit: React.FormEventHandler<HTMLFormElement>
  children: React.ReactNode
}

export function PasswordResetCard({
  step,
  isComplete,
  isSubmitting,
  error,
  onSubmit,
  children,
}: PasswordResetCardProps) {
  const { t } = useLanguage()
  const content =
    step === "request"
      ? {
          Icon: MailIcon,
          title: t("忘记密码"),
          description: t("输入你的邮箱，我们会发送密码重置链接"),
          submitLabel: t("发送重置链接"),
          successTitle: t("重置链接已发送"),
          successDescription: t(
            "如果该邮箱已注册，我们已发送重置链接，请检查邮箱"
          ),
        }
      : {
          Icon: KeyRoundIcon,
          title: t("重置密码"),
          description: t("设置新密码后即可重新登录"),
          submitLabel: t("重置密码"),
          successTitle: t("密码已重置"),
          successDescription: t("密码重置成功，请使用新密码登录"),
        }
  const submitButton = (
    <Button type="submit" disabled={isSubmitting} aria-busy={isSubmitting}>
      {isSubmitting ? (
        <LoaderCircleIcon className="animate-spin" aria-hidden="true" />
      ) : null}
      {content.submitLabel}
    </Button>
  )

  return (
    <main className="flex min-h-dvh items-start justify-center bg-muted/30 p-6 py-8 pt-[max(2rem,env(safe-area-inset-top))] pb-[max(2rem,env(safe-area-inset-bottom))] sm:items-center sm:py-6">
      <Card className="w-full max-w-sm">
        <CardHeader>
          <h1 className="flex items-center gap-2 leading-none font-medium">
            <content.Icon className="size-4" aria-hidden="true" />
            {content.title}
          </h1>
          <CardDescription>{content.description}</CardDescription>
        </CardHeader>
        <CardContent>
          {isComplete ? (
            <div
              className="grid gap-4 text-center"
              role="status"
              aria-live="polite"
            >
              <CheckCircle2Icon
                className="mx-auto size-10 text-emerald-600"
                aria-hidden="true"
              />
              <div className="grid gap-1">
                <p className="font-medium">{content.successTitle}</p>
                <p className="text-sm text-muted-foreground">
                  {content.successDescription}
                </p>
              </div>
              <Button asChild>
                <Link href="/login">{t("前往登录")}</Link>
              </Button>
            </div>
          ) : (
            <form
              className="grid gap-4"
              onSubmit={onSubmit}
              aria-busy={isSubmitting}
            >
              <FieldGroup>{children}</FieldGroup>
              {error ? (
                <p id="reset-error" className="text-sm text-destructive" role="alert">
                  {error}
                </p>
              ) : null}
              {step === "request" ? (
                <div className="grid gap-2">
                  {submitButton}
                  <Button type="button" variant="ghost" asChild>
                    <Link href="/login">{t("前往登录")}</Link>
                  </Button>
                </div>
              ) : (
                submitButton
              )}
            </form>
          )}
        </CardContent>
      </Card>
    </main>
  )
}
