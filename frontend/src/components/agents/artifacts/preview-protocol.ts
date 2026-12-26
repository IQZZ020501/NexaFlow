import type { PreviewFormat } from "@/lib/agent-artifacts"

export type ViewerFormat = Exclude<PreviewFormat, "html">
export type PreviewPosition = { page: number; sheet: number; zoom: number }
export type PreviewMetadata = {
  pageCount: number
  sheets: string[]
  truncated: boolean
  fileCount?: number
}
export type Viewer = {
  metadata: PreviewMetadata
  render(position: PreviewPosition): Promise<void> | void
  destroy(): void
}

export type PreviewCommand =
  | {
      type: "open"
      channel: string
      format: ViewerFormat
      bytes: ArrayBuffer
      emptyLabel: string
    }
  | { type: "position"; channel: string; position: PreviewPosition }

/** The viewer receives bytes, never a bearer URL or host credentials. */
export function filePreviewDocument(origin: string, channel: string) {
  const assetBase = `${new URL(origin).origin}/file-preview/`
  const policy = [
    "default-src 'none'",
    `script-src ${assetBase} blob: 'wasm-unsafe-eval'`,
    "style-src 'unsafe-inline'",
    "img-src data: blob:",
    `font-src ${assetBase} data: blob:`,
    `connect-src ${assetBase} blob:`,
    `worker-src ${assetBase} blob:`,
    "frame-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join("; ")
  if (!/^[a-zA-Z0-9-]+$/.test(channel))
    throw new Error("Invalid preview channel")
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}"><meta name="referrer" content="no-referrer"><meta name="viewport" content="width=device-width, initial-scale=1"><style>
    html,body{margin:0;color:#171717;font-family:system-ui,sans-serif}
    *{box-sizing:border-box}
    @media not (forced-colors:active){
      *{scrollbar-width:thin;scrollbar-color:#888 transparent}
    }
    #preview{height:100vh;padding:16px;overflow:auto;overscroll-behavior:contain}
    a{pointer-events:none}
    img{max-width:100%}
    #preview.markdown{background:white;line-height:1.7;overflow-wrap:anywhere}
    .markdown article{max-width:52em;margin:auto;font-size:14px}
    .markdown article>:first-child{margin-top:0}
    .markdown :is(h1,h2,h3,h4,h5,h6){line-height:1.3}
    .markdown blockquote{margin-inline:0;padding-left:1em;border-left:3px solid #d4d4d8;color:#52525b}
    .markdown :is(pre,code){background:#f5f5f5;border-radius:4px}
    .markdown :not(pre)>code{padding:.1em .3em}
    .markdown pre{padding:1em;overflow-x:auto}
    .markdown table{display:block;overflow-x:auto;border-collapse:collapse}
    .markdown :is(th,td){padding:.35em .65em;border:1px solid #e4e4e7}
    .markdown th{background:#f5f5f5}
    #preview>canvas{display:block;margin:auto;background:white}
    .docx-wrapper{padding:0!important;background:transparent!important}
    .docx-wrapper>section.docx{margin:0 auto 16px!important}
    .slides{display:flex}
    .slides>div{position:relative;flex:none;margin:auto;overflow:hidden}
    #preview>canvas,.slides>div,.docx-wrapper>section.docx{
      box-shadow:0 0 0 1px #0001,0 2px 6px #0000000a,0 6px 20px #00000008!important
    }
    #preview.workbook{padding:0;background:white;font-size:13px;line-height:1.5}
    .workbook>div:not(:has(table)){padding:16px}
    .workbook table{border-collapse:collapse;background:white}
    .workbook :is(td,th){border:1px solid #e4e4e7;padding:5px 9px;max-width:400px;white-space:pre-wrap;overflow-wrap:anywhere}
    .workbook th{background:#f5f5f5;color:#52525b;font-size:12px;font-weight:500;position:sticky;top:0}
  </style></head><body><main id="preview"></main><script id="viewer" data-channel="${channel}" type="module" crossorigin="anonymous" src="${assetBase}viewer.js"></script></body></html>`
}

export { validateOfficeArchive } from "./preview-runtime/archive"
