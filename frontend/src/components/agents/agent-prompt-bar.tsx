"use client"

import * as React from "react"
import type { Components } from "react-markdown"

import { MarkdownContent } from "@/components/knowledge/markdown-content"
import { cn } from "@/lib/utils"
import { readPromptMarkdown } from "./prompt-markdown"

export function AgentPromptBar({
  className,
  ...props
}: React.ComponentProps<"form">) {
  return (
    <form
      {...props}
      className={`${cn(
        "agent-beautiful bui-prompt-bar mx-auto max-w-3xl",
        "border-input bg-muted/20 shadow-xs",
        className
      )} bg-card shadow-sm`}
    />
  )
}

// A pasted draft should never load images, open links or start a diagram viewer.
const draftComponents: Components = {
  img: ({ alt, src }) => (
    <span contentEditable={false} data-image={`![${alt ?? ""}](${src ?? ""})`}>
      [{alt}]
    </span>
  ),
  a: ({ children, href }) => (
    <span data-link={href} className="underline">
      {children}
    </span>
  ),
  pre: ({ children }) => (
    <pre className="overflow-x-auto rounded-md bg-muted p-2">{children}</pre>
  ),
}

type PromptInputProps = Pick<
  React.ComponentProps<"textarea">,
  | "aria-label"
  | "enterKeyHint"
  | "disabled"
  | "placeholder"
  | "autoComplete"
  | "rows"
> & {
  value: string
  maxLength: number
  onValueChange: (value: string) => void
  onLimit: () => void
  onPaste: React.ClipboardEventHandler<HTMLElement>
}

export function AgentPromptInput({
  value,
  maxLength,
  onValueChange,
  onLimit,
  onPaste,
  ...props
}: PromptInputProps) {
  const ref = React.useRef<HTMLTextAreaElement>(null)
  const editor = React.useRef<HTMLDivElement>(null)
  const restoreFocus = React.useRef(false)
  // Keep React's initial render stable while the browser owns selection and IME edits.
  const [draft, setDraft] = React.useState<{
    source: string
    value: string
    revision: number
    beforePaste: string | null
  } | null>(null)
  if (draft && draft.value !== value) setDraft(null)
  const revision = draft?.revision ?? 0
  const plainText = draft ? null : value

  function renderDraft(source: string, beforePaste: string | null = null) {
    setDraft(
      source
        ? { source, value: source, revision: revision + 1, beforePaste }
        : null
    )
  }

  React.useLayoutEffect(() => {
    const rich = editor.current
    if (!rich) return
    if (
      !rich.querySelector(
        "p > *, h1, h2, h3, h4, h5, h6, ul, ol, blockquote, pre, table, hr"
      )
    ) {
      restoreFocus.current = true
      setDraft(null)
      return
    }
    // plaintext-only preserves even the parser's whitespace between block tags.
    for (const block of rich.querySelectorAll(
      "div, ul, ol, blockquote, table, thead, tbody, tr"
    )) {
      for (const node of block.childNodes) {
        if (node.nodeType === Node.TEXT_NODE && node.textContent === "\n") {
          node.textContent = ""
        }
      }
    }
    rich.focus({ preventScroll: true })
    const selection = window.getSelection()
    selection?.selectAllChildren(rich)
    selection?.collapseToEnd()
    return () => {
      restoreFocus.current =
        document.activeElement === rich ||
        document.activeElement === document.body
    }
  }, [revision])

  React.useLayoutEffect(() => {
    const element = ref.current
    if (!element || plainText === null) return
    element.style.height = "auto"
    element.style.height = `${Math.min(160, Math.max(32, element.scrollHeight))}px`
    if (restoreFocus.current) {
      restoreFocus.current = false
      element.focus({ preventScroll: true })
    }
  }, [plainText])

  function onKeyDown(event: React.KeyboardEvent<HTMLElement>) {
    if (event.nativeEvent.isComposing) return
    // The initial paste belongs to the textarea's undo stack, before focus moved.
    if (
      draft &&
      draft.source === value &&
      draft.beforePaste !== null &&
      (event.ctrlKey || event.metaKey) &&
      !event.shiftKey &&
      event.key.toLowerCase() === "z"
    ) {
      event.preventDefault()
      const previous = draft.beforePaste
      renderDraft(previous)
      onValueChange(previous)
    } else if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault()
      ref.current?.form?.requestSubmit()
    }
  }

  function update(text: string, event: Event) {
    const paste = (event as InputEvent).inputType === "insertFromPaste"
    if (text.length > maxLength) {
      onLimit()
      renderDraft(value)
      return
    }
    if (paste) renderDraft(text, value)
    else if (draft) setDraft(text ? { ...draft, value: text } : null)
    onValueChange(text)
  }

  return (
    <>
      <textarea
        {...props}
        ref={ref}
        value={value}
        maxLength={maxLength}
        hidden={!!draft}
        className={draft ? undefined : "bui-prompt-input"}
        onPaste={onPaste}
        onChange={(event) => update(event.target.value, event.nativeEvent)}
        onKeyDown={onKeyDown}
      />
      {draft && (
        <div
          key={revision}
          ref={editor}
          role="textbox"
          aria-label={props["aria-label"]}
          aria-multiline="true"
          aria-disabled={props.disabled}
          enterKeyHint={props.enterKeyHint}
          contentEditable={props.disabled ? false : "plaintext-only"}
          suppressContentEditableWarning
          className="bui-prompt-input cursor-text overflow-auto overscroll-contain"
          onPaste={onPaste}
          onKeyDown={onKeyDown}
          onInput={(event) =>
            update(readPromptMarkdown(event.currentTarget), event.nativeEvent)
          }
        >
          <MarkdownContent
            content={draft.source}
            components={draftComponents}
            className="[font-size:inherit] [line-height:inherit] wrap-anywhere"
          />
        </div>
      )}
    </>
  )
}
