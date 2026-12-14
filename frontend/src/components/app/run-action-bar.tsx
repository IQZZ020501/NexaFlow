"use client"

import {
  LoaderCircleIcon,
  RefreshCwIcon,
  ThumbsDownIcon,
  ThumbsUpIcon,
} from "lucide-react"

import { Button } from "@/components/ui/button"
import { CopyButton } from "@/components/ui/copy-button"
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import type { TFunction } from "@/i18n"
import { cn } from "@/lib/utils"

type FeedbackValue = "positive" | "negative" | null

type RunActionBarProps = {
  result: string
  feedback?: FeedbackValue
  regenerating?: boolean
  feedbackPending?: boolean
  regenerateDisabled?: boolean
  regenerateLabel?: string
  onRegenerate: () => void
  onFeedback: (value: FeedbackValue) => void
  t: TFunction
}

/**
 * Returns the localized confirmation shown after feedback is saved.
 */
export function feedbackConfirmationLabel(
  feedback: FeedbackValue,
  t: TFunction
) {
  if (feedback === "positive") return t("已点赞")
  if (feedback === "negative") return t("已点踩")
  return t("已取消反馈")
}

/**
 * Renders controls for regenerating a result, submitting feedback, and copying its text.
 *
 * @param result - The result text to copy
 * @param feedback - The currently selected feedback option
 * @param regenerating - Whether result regeneration is in progress
 * @param feedbackPending - Whether feedback submission is in progress
 * @param regenerateDisabled - Whether regeneration is explicitly disabled
 * @param onRegenerate - Handles result regeneration
 * @param onFeedback - Handles feedback selection changes
 * @param t - Translates control labels
 */
export function RunActionBar({
  result,
  feedback = null,
  regenerating = false,
  feedbackPending = false,
  regenerateDisabled = false,
  regenerateLabel,
  onRegenerate,
  onFeedback,
  t,
}: RunActionBarProps) {
  const label = regenerating
    ? t("正在重新生成")
    : (regenerateLabel ?? t("重新生成"))
  const regenerateButtonDisabled =
    regenerateDisabled || regenerating || feedbackPending
  const feedbackButtonsDisabled = regenerating || feedbackPending
  const positiveSelected = feedback === "positive"
  const negativeSelected = feedback === "negative"
  const positiveLabel = t(positiveSelected ? "取消点赞" : "点赞")
  const negativeLabel = t(negativeSelected ? "取消点踩" : "点踩")

  return (
    <TooltipProvider delayDuration={250}>
      <div className="mt-1 flex flex-wrap items-center justify-end gap-1">
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              className="text-muted-foreground"
              aria-label={label}
              title={label}
              aria-busy={regenerating}
              disabled={regenerateButtonDisabled}
              onClick={onRegenerate}
            >
              {regenerating ? (
                <LoaderCircleIcon className="animate-spin motion-reduce:animate-none" />
              ) : (
                <RefreshCwIcon />
              )}
            </Button>
          </TooltipTrigger>
          <TooltipContent>{label}</TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              className={cn(
                "text-muted-foreground",
                positiveSelected &&
                  "bg-primary/10 text-primary hover:bg-primary/15 hover:text-primary dark:bg-primary/20"
              )}
              aria-label={positiveLabel}
              aria-pressed={positiveSelected}
              disabled={feedbackButtonsDisabled}
              onClick={() => onFeedback(positiveSelected ? null : "positive")}
            >
              <ThumbsUpIcon
                className={
                  positiveSelected ? "fill-current stroke-[2.25]" : undefined
                }
              />
            </Button>
          </TooltipTrigger>
          <TooltipContent>{positiveLabel}</TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              className={cn(
                "text-muted-foreground",
                negativeSelected &&
                  "bg-primary/10 text-primary hover:bg-primary/15 hover:text-primary dark:bg-primary/20"
              )}
              aria-label={negativeLabel}
              aria-pressed={negativeSelected}
              disabled={feedbackButtonsDisabled}
              onClick={() => onFeedback(negativeSelected ? null : "negative")}
            >
              <ThumbsDownIcon
                className={
                  negativeSelected ? "fill-current stroke-[2.25]" : undefined
                }
              />
            </Button>
          </TooltipTrigger>
          <TooltipContent>{negativeLabel}</TooltipContent>
        </Tooltip>
        <CopyButton t={t} value={result} />
      </div>
    </TooltipProvider>
  )
}
