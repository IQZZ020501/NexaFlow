// Each silhouette fits a 10 × 10 pixel grid. The cutouts show the row's background.
const profiles = [
  {
    name: "Turing",
    color: "text-sky-600 dark:text-sky-400",
    face: "M4 0h2v2h2v1h1v1h1v3H9v1H8v1H2V8H1V7H0V4h1V3h1V2h2z M3 4v2h1V4z M6 4v2h1V4z",
  },
  {
    name: "Curie",
    color: "text-violet-600 dark:text-violet-400",
    face: "M1 1h2v1h4V1h2v7H8v1H2V8H1z M2 4h2v2H2z M6 4h2v2H6z M4 7h2v1H4z",
  },
  {
    name: "Kepler",
    color: "text-emerald-600 dark:text-emerald-400",
    face: "M3 1h4v1h1v1h1v2h1v3H8v2H7V8H3v2H2V8H0V5h1V3h1V2h1z M2 4v2h1V4z M7 4v2h1V4z",
  },
  {
    name: "Lovelace",
    color: "text-rose-600 dark:text-rose-400",
    face: "M2 0h1v2h4V0h1v2h1v1h1v4H9v1H8v1H6V8H4v1H2V8H1V7H0V3h1V2h1z M2 4h2v2H2z M6 4h2v2H6z",
  },
  {
    name: "Euler",
    color: "text-amber-600 dark:text-amber-400",
    face: "M3 0h4v1H6v1h2v1h2v4H8v2H2V7H0V3h2V2h2V1H3z M2 4h6v2H2z M4 4h2v1H4z",
  },
  {
    name: "Darwin",
    color: "text-teal-600 dark:text-teal-400",
    face: "M1 1h1v1h1v1h4V2h1V1h1v3h1v4H8V7H7v2H3V7H2v1H0V4h1z M2 4h2v2H2z M6 4h2v2H6z",
  },
  {
    name: "Hubble",
    color: "text-indigo-600 dark:text-indigo-400",
    face: "M3 1h4v1h1v1h1v1h1v2H9v1H8v2H6V8H4v1H2V7H1V6H0V4h1V3h1V2h1z M3 3h4v4H3z M4 4h2v2H4z",
  },
  {
    name: "Pascal",
    color: "text-orange-600 dark:text-orange-400",
    face: "M1 2h8v2h1v2H9v2H7v1H6V8H4v1H3V8H1V6H0V4h1z M2 3h2v2H2z M6 3h2v2H6z M3 6h4v1H3z",
  },
] as const

/** Rotate the roster per Run, retaining each assignment through progress and replay. */
export function subagentProfile(runId: string, index: number) {
  const offset = Array.from(runId).reduce((sum, c) => sum + c.charCodeAt(0), 0)
  return profiles[(offset + index) % profiles.length]
}

export function SubagentAvatar({
  profile,
}: {
  profile: (typeof profiles)[number]
}) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 10 10"
      shapeRendering="crispEdges"
      fill="currentColor"
      className={`size-4 shrink-0 ${profile.color}`}
    >
      <path fillRule="evenodd" d={profile.face} />
    </svg>
  )
}
