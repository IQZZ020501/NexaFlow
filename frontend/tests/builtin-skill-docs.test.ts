import { expect, test } from "bun:test"
import { resolve } from "node:path"

import { BUILTIN_SKILL_DOCS } from "@/lib/builtin-skill-docs"

test("the displayed file guides match the instructions shipped to agents", async () => {
  for (const name of ["documents", "pdf", "pptx", "spreadsheets"] as const) {
    const path = resolve(
      import.meta.dir,
      "../../sandbox/skills",
      name,
      "SKILL.md"
    )
    expect(await Bun.file(path).text()).toBe(
      BUILTIN_SKILL_DOCS[`${name}_skill`]
    )
  }
})
