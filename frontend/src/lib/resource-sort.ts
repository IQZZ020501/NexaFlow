export type ResourceSortKey = "updated_at" | "created_at" | "name"

export function sortResources<
  T extends { created_at?: string; updated_at?: string },
>(
  resources: T[],
  sortKey: ResourceSortKey,
  locale: string,
  getName: (resource: T) => string
) {
  const collator = new Intl.Collator(locale, {
    numeric: true,
    sensitivity: "base",
  })
  return [...resources].sort((left, right) => {
    if (sortKey === "name") {
      return collator.compare(getName(left), getName(right))
    }
    return (
      Date.parse(right[sortKey] ?? "") - Date.parse(left[sortKey] ?? "") ||
      collator.compare(getName(left), getName(right))
    )
  })
}
