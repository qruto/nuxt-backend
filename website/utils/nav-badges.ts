import type { ContentNavigationItem } from '@nuxt/content'

/**
 * The navigation badge of a page in the experimental tier
 * (modules/docs-pages.ts), which the chrome hoists to where the surface it
 * marks starts.
 */
export const EXPERIMENTAL_BADGE = { label: 'Experimental', color: 'warning', variant: 'subtle' } as const

export type NavBadge = typeof EXPERIMENTAL_BADGE

/** A badge's label, whatever shape the navigation gave it. */
export function badgeLabel(badge: unknown): string | undefined {
  if (typeof badge === 'string') return badge
  const label = (badge as { label?: unknown } | undefined)?.label
  return typeof label === 'string' ? label : undefined
}

const labelOf = (item: ContentNavigationItem): string | undefined => badgeLabel(item.badge)

/**
 * The navigation with each badge where its surface starts: an entry whose
 * every page carries the same badge carries it once, and its pages none. A
 * whole tab of experimental pages (AI) is badged in the tab row, a group on
 * its name. Children with different badges, or none, keep their own, and their
 * group has none: Nuxt Content gives it its index page's, which speaks for
 * that page alone.
 */
export function hoistBadges(items: ContentNavigationItem[]): ContentNavigationItem[] {
  return items.map((item) => {
    if (!item.children?.length) return item
    const children = hoistBadges(item.children)
    const label = labelOf(children[0]!)
    if (!label || !children.every(child => labelOf(child) === label)) {
      const { badge: _, ...group } = item
      return { ...group, children }
    }
    return { ...item, badge: children[0]!.badge, children: children.map(({ badge: _, ...child }) => child) }
  })
}
