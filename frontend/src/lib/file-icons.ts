// Only names from this catalog can become SVG fragment identifiers.
function iconLookup(groups: Record<string, string>) {
  const icons = new Map<string, string>()
  for (const [icon, keys] of Object.entries(groups)) {
    for (const key of keys.split(" ")) icons.set(key, icon)
  }
  return icons
}

const fileExtensions = iconLookup({
  archive: "7z bz2 gz rar tar tgz xz zip",
  audio: "aac aif aiff flac m4a mp3 oga ogg opus wav weba wma",
  code: "bash bat bazel build bzl c cc cjs cpp cs css cts cxx dockerfile fish go gql gradle graphql h hh hpp ini ipynb java js json json5 jsonc jsonl jsx kt kts less lua m makefile mermaid mjs mk mm mmd mts ninja php pl properties ps1 py rb rs sass scss sh sql svelte swift toml ts tsx vue xml yaml yml zsh",
  excel: "xls xlsm xlsx",
  figma: "fig",
  "google-docs": "gdoc",
  "google-sheets": "gsheet",
  "google-slides": "gslides",
  html: "htm html",
  image: "avif bmp gif heic heif ico jfif jpeg jpg png svg tif tiff webp",
  model: "3ds blend dae fbx glb gltf obj ply stl usdz",
  pdf: "pdf",
  powerpoint: "ppt pptx",
  slides: "key",
  table: "csv tsv",
  text: "dotenv env epub gitignore lock log markdown md mdown mdx mkd rst rtf txt",
  video: "3gp avi m4v mkv mov mp4 mpeg mpg webm wmv",
  word: "doc docx",
})

const projectFilenames = iconLookup({
  agents: "agents.md agents.override.md",
  babel:
    ".babelrc .babelrc.json babel.config.cjs babel.config.js babel.config.json babel.config.mjs",
  bash: ".bash_profile .bashrc .zprofile .zshenv .zshrc",
  biome: "biome.json biome.jsonc",
  bootstrap:
    "bootstrap.bundle.js bootstrap.bundle.min.js bootstrap.css bootstrap.js bootstrap.min.css bootstrap.min.js",
  browserslist: ".browserslistrc",
  build: "makefile",
  bun: "bun.lock bun.lockb bunfig.toml",
  claude: "claude.md",
  docker:
    ".dockerignore compose.yaml compose.yml docker-compose.override.yml docker-compose.yaml docker-compose.yml dockerfile",
  drizzle: "drizzle.config.js drizzle.config.ts",
  elixir: "mix.lock",
  eslint:
    ".eslintignore .eslintrc .eslintrc.cjs .eslintrc.js .eslintrc.json .eslintrc.yaml .eslintrc.yml eslint.config.cjs eslint.config.js eslint.config.mjs eslint.config.mts eslint.config.ts",
  git: ".gitattributes .gitignore .gitkeep .gitmodules",
  markdown: "readme.md",
  mise: ".mise.local.toml .mise.toml mise.local.lock mise.local.toml mise.lock mise.toml",
  nextjs: "next.config.js next.config.mjs next.config.mts next.config.ts",
  npm: ".npmignore .npmrc package-lock.json package.json",
  nuxt: "nuxt.config.js nuxt.config.mjs nuxt.config.mts nuxt.config.ts",
  oxc: ".oxfmtrc.json .oxfmtrc.jsonc .oxlintrc.json .oxlintrc.jsonc oxfmt.config.mts oxfmt.config.ts oxlint.config.mts oxlint.config.ts",
  pnpm: "pnpm-lock.yaml pnpm-lock.yml pnpm-workspace.yaml pnpm-workspace.yml pnpmfile.cjs pnpmfile.js",
  postcss:
    ".postcssrc .postcssrc.json .postcssrc.yaml .postcssrc.yml postcss.config.cjs postcss.config.js postcss.config.mjs postcss.config.ts",
  prettier:
    ".prettierignore .prettierrc .prettierrc.cjs .prettierrc.js .prettierrc.json .prettierrc.mjs .prettierrc.toml .prettierrc.yaml .prettierrc.yml prettier.config.cjs prettier.config.js prettier.config.mjs",
  prisma:
    "prisma.config.cjs prisma.config.cts prisma.config.js prisma.config.mjs prisma.config.mts prisma.config.ts",
  rolldown:
    "rolldown.config.cjs rolldown.config.cts rolldown.config.js rolldown.config.mjs rolldown.config.mts rolldown.config.ts",
  ruby: "gemfile rakefile",
  skill: "skill.md",
  stylelint:
    ".stylelintignore .stylelintrc .stylelintrc.cjs .stylelintrc.js .stylelintrc.json .stylelintrc.mjs .stylelintrc.yaml .stylelintrc.yml stylelint.config.cjs stylelint.config.js stylelint.config.mjs",
  svgo: "svgo.config.cjs svgo.config.js svgo.config.mjs svgo.config.ts",
  tailwind:
    "tailwind.config.cjs tailwind.config.js tailwind.config.mjs tailwind.config.ts",
  terraform: ".terraform.lock.hcl",
  vercel: ".vercelignore vercel.json vercel.toml vercel.ts",
  vite: "vite.config.js vite.config.mjs vite.config.mts vite.config.ts",
  vitest:
    "vitest.config.cjs vitest.config.cts vitest.config.js vitest.config.mjs vitest.config.mts vitest.config.ts vitest.workspace.js vitest.workspace.mjs vitest.workspace.mts vitest.workspace.ts",
  webpack:
    "webpack.config.babel.js webpack.config.cjs webpack.config.js webpack.config.mjs webpack.config.ts",
})

const projectExtensions = iconLookup({
  astro: "astro",
  bash: "bash csh fish ksh sh zsh",
  build: "bazel build bzl gradle makefile mk ninja",
  c: "c h",
  cpp: "cc cpp cxx hh hpp hxx inl",
  csharp: "cs",
  css: "css less postcss styl",
  database: "db sql sqlite sqlite3",
  elixir: "ex exs",
  font: "eot otf ttf woff woff2",
  go: "go",
  graphql: "gql graphql",
  hashes: "checksum md5 sha sha1 sha256 sum",
  html: "htm html xhtml",
  image: "avif bmp gif icns ico jpeg jpg png tif tiff webp",
  java: "java",
  javascript: "cjs js mjs",
  "javascript-test": "spec.js spec.jsx test.js test.jsx",
  json: "json json5 jsonc jsonl",
  kotlin: "kt kts",
  markdown: "markdown md mdx mdx.tsx",
  mcp: "mcp",
  notebook: "ipynb",
  objc: "m mm",
  php: "php",
  prisma: "prisma",
  python: "py pyi pyw pyx",
  react: "jsx tsx",
  ruby: "erb gemspec rake rb",
  rust: "rs",
  sass: "sass scss",
  svelte: "svelte",
  svg: "svg",
  swift: "swift",
  table: "csv ods tsv",
  terraform: "tf tfstate tfvars",
  text: "authors cfg changelog conf contributors editorconfig env env.development env.local env.production ini license log rst rtf txt",
  toml: "toml",
  typescript: "cts mts ts",
  "typescript-test": "spec.ts spec.tsx test.ts test.tsx",
  vscode: "code-workspace",
  vue: "vue",
  wasm: "wasm wast wat",
  yml: "yaml yml",
  zig: "zig",
  zip: "7z bz2 gz jar rar tar tgz war xz zip",
})

const mediaTypes = iconLookup({
  word: "application/msword application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  excel:
    "application/vnd.ms-excel application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  powerpoint:
    "application/vnd.ms-powerpoint application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "google-docs": "application/vnd.google-apps.document",
  "google-sheets": "application/vnd.google-apps.spreadsheet",
  "google-slides": "application/vnd.google-apps.presentation",
  pdf: "application/pdf",
  table: "text/csv text/tab-separated-values",
  html: "text/html",
  code: "application/json application/xml text/javascript",
  archive: "application/zip application/gzip application/x-zip-compressed",
})

export function fileIconName(
  filename: string,
  {
    project = false,
    contentType = "",
  }: { project?: boolean; contentType?: string } = {}
) {
  const name = filename.split(/[\\/]/).pop()!.trim().toLowerCase()
  const parts = name.split(".")
  const extension = parts.length > 1 ? parts.at(-1)! : ""

  if (project) {
    // A named config or a compound suffix like .test.tsx beats the language.
    const compound = parts.length > 2 ? parts.slice(-2).join(".") : ""
    const icon =
      projectFilenames.get(name) ??
      projectExtensions.get(compound) ??
      projectExtensions.get(extension)
    if (icon) return `tree-${icon}`
  }

  const icon = fileExtensions.get(extension)
  if (icon) return icon
  if (name === "dockerfile" || name === "makefile") return "code"

  // Browsers can report a .ts source file as video/mp2t. Prefer the filename.
  const type = contentType.split(";")[0].trim().toLowerCase()
  const mediaIcon = mediaTypes.get(type)
  if (mediaIcon) return mediaIcon
  switch (type.split("/")[0]) {
    case "image":
      return "image"
    case "audio":
      return "audio"
    case "video":
      return "video"
    case "model":
      return "model"
    case "text":
      return "text"
    default:
      return "file"
  }
}
