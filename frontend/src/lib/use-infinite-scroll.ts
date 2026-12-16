"use client"

import * as React from "react"

export const CARD_BATCH_SIZE = 50

/**
 * A local search or folder can hide every card in a page. Keep filling the
 * first visible batch even if the sentinel never leaves the viewport.
 * Only a change in the loaded/visible counts advances a scan, so a failed
 * request waits for a manual retry instead of starting a retry loop.
 */
export function useFilteredCardScroll(
  loadMore: () => void,
  loaded: number,
  visible: number,
  canLoadMore: boolean
) {
  const fetchNext = React.useEffectEvent(loadMore)
  React.useEffect(() => {
    if (canLoadMore && visible < loaded && visible < CARD_BATCH_SIZE) {
      fetchNext()
    }
  }, [loaded, visible, canLoadMore])

  return useInfiniteScroll(() => {
    if (canLoadMore) loadMore()
  })
}

/**
 * Creates a callback ref that loads more content when its element approaches the viewport.
 *
 * @param loadMore - Callback invoked when the observed element intersects the viewport.
 * @returns A callback ref for the element used as the infinite-scroll sentinel.
 */
export function useInfiniteScroll(loadMore: () => void) {
  const loadMoreRef = React.useRef(loadMore)
  React.useLayoutEffect(() => {
    loadMoreRef.current = loadMore
  }, [loadMore])

  return React.useCallback((node: HTMLDivElement | null) => {
    if (!node) {
      return undefined
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          loadMoreRef.current()
        }
      },
      { rootMargin: "200px 0px" },
    )
    observer.observe(node)
    return () => observer.disconnect()
  }, [])
}
