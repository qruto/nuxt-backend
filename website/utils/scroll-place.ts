/** A computed length in pixels: `scroll-padding-top` reads `auto` until a stylesheet sets one. */
const pixels = (length: string) => Number.parseFloat(length) || 0

/** Where a page opens, for a hash as the router gives it, decoded: where the reader left it, at the heading its hash names, or at its top. */
export function scrollPlace(hash: string, saved: { left: number, top: number } | null) {
  if (saved) return saved
  const target = hash && document.getElementById(hash.slice(1))
  if (!target) return { left: 0, top: 0 }
  return { el: target, top: pixels(getComputedStyle(target).scrollMarginTop) + pixels(getComputedStyle(document.documentElement).scrollPaddingTop) }
}
