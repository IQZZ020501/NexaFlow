import type { TFunction } from "@/i18n"
import type { InstallStage, IntegrationProvider } from "@/lib/api/integrations"
import { integrationCatalog } from "@/lib/integrations"

export type InstallProgress = InstallStage | "confirming" | "reconnecting"

export function installStageLabel(stage: InstallProgress, t: TFunction) {
  switch (stage) {
    case "confirming":
      return t("正在确认授权结果…")
    case "reconnecting":
      return t("连接中断，正在重新查询授权结果…")
    case "waiting":
      return t("沙箱繁忙，正在等待空位…")
    case "sandbox":
      return t("正在启动安装环境…")
    case "cache":
      return t("正在检查安装包缓存…")
    case "download":
      return t("正在下载并验证安装包…")
    case "verify":
      return t("正在验证缓存的安装包…")
    case "save":
      return t("正在保存已验证的安装包…")
    case "authorization":
      return t("正在获取授权链接…")
    default:
      return t("正在安装并验证 CLI…")
  }
}

const loadingStyles = `
  * { box-sizing: border-box; }
  body {
    margin: 0;
    min-height: 100vh;
    min-height: 100svh;
    display: grid;
    place-items: center;
    padding: 2rem 1.5rem;
    background: var(--background);
    color: var(--foreground);
    -webkit-font-smoothing: antialiased;
  }
  main { width: 100%; max-width: 24rem; text-align: center; }
  .integration-icon {
    display: grid;
    place-items: center;
    width: 4.5rem;
    height: 4.5rem;
    margin: 0 auto;
    border: 1px solid var(--border);
    border-radius: calc(var(--radius) * 1.8);
    background: var(--muted);
  }
  .integration-icon img { width: 2.5rem; height: 2.5rem; object-fit: contain; }
  .integration-status {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 0.625rem;
    margin: 1.75rem 0 0.75rem;
  }
  h1 { margin: 0; font-size: 1.25rem; font-weight: 600; line-height: 1.5; letter-spacing: -0.025em; }
  p { margin: 0; color: var(--muted-foreground); font-size: 0.875rem; line-height: 1.75; overflow-wrap: anywhere; }
  .integration-spinner {
    flex-shrink: 0;
    width: 1rem;
    height: 1rem;
    border: 2px solid var(--border);
    border-top-color: var(--primary);
    border-radius: 50%;
    animation: integration-spin 0.8s linear infinite;
  }
  @keyframes integration-spin { to { transform: rotate(360deg); } }
  @media (prefers-reduced-motion: reduce) {
    .integration-spinner { animation: none; }
  }
`

// Render synchronously into the reserved popup, before a cold installation
// starts. Keeping this document local avoids a page load racing the OAuth URL.
export function showIntegrationLoading(
  popup: Window,
  provider: IntegrationProvider,
  t: TFunction,
  reauthorizing = false
) {
  const target = popup.document
  if (!target?.body) return

  const sourceRoot = document.documentElement
  const root = target.documentElement
  const theme = getComputedStyle(sourceRoot)
  for (const attribute of sourceRoot.attributes) {
    if (
      attribute.name === "lang" ||
      attribute.name === "class" ||
      attribute.name.startsWith("data-")
    )
      root.setAttribute(attribute.name, attribute.value)
  }
  for (const token of [
    "--background",
    "--foreground",
    "--muted",
    "--muted-foreground",
    "--border",
    "--primary",
    "--radius",
  ])
    root.style.setProperty(token, theme.getPropertyValue(token))
  root.style.colorScheme = theme.colorScheme
  root.style.fontFamily = getComputedStyle(document.body).fontFamily
  root.style.fontSize = theme.fontSize

  // Reuse the app's cached stylesheets, including its selected font face.
  for (const link of document.querySelectorAll<HTMLLinkElement>(
    'link[rel="stylesheet"]'
  ))
    target.head.appendChild(link.cloneNode(true))

  function element<K extends keyof HTMLElementTagNameMap>(
    tag: K,
    className: string,
    text?: string
  ) {
    const node = target.createElement(tag)
    node.className = className
    if (text) node.textContent = text
    return node
  }

  const integration = integrationCatalog.find(
    (entry) => entry.provider === provider
  )!
  const name = t(integration.name)
  target.title = reauthorizing ? t("重新授权飞书") : t("安装 {name}", { name })
  const viewport = target.createElement("meta")
  viewport.name = "viewport"
  viewport.content = "width=device-width, initial-scale=1"
  const favicon = target.createElement("link")
  favicon.rel = "icon"
  favicon.href = "/NexaFlow-favicon.svg"
  const style = target.createElement("style")
  style.textContent = loadingStyles
  target.head.append(viewport, favicon, style)

  const main = element("main", "")
  main.setAttribute("aria-labelledby", "integration-loading-title")
  const icon = element("div", "integration-icon")
  icon.setAttribute("aria-hidden", "true")
  const image = element("img", "")
  image.src = integration.icon
  image.alt = ""
  icon.appendChild(image)
  const status = element("div", "integration-status")
  status.setAttribute("role", "status")
  const spinner = element("span", "integration-spinner")
  spinner.setAttribute("aria-hidden", "true")
  const title = element("h1", "", t("正在准备{name}", { name }))
  title.id = "integration-loading-title"
  status.append(spinner, title)
  main.append(
    icon,
    status,
    element(
      "p",
      "",
      t("准备完成后将自动跳转至登录授权页面，请保持此窗口打开。")
    )
  )
  target.body.replaceChildren(main)
  return (stage: InstallStage) => {
    title.textContent = installStageLabel(stage, t)
  }
}
