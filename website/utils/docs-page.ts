import type { DocsCollectionItem } from '@nuxt/content'
import type { InjectionKey, Ref } from 'vue'

/** The docs page on screen, which the page provides to its aside. */
export const DOCS_PAGE: InjectionKey<Ref<DocsCollectionItem | null | undefined>> = Symbol('docs-page')

/**
 * A page's last-updated date, as the aside prints it (Dec 9, 2026): the same
 * day on the server and in every browser. Written without `Intl`, whose first
 * date formatter took a slow phone some 150 ms while the page was starting.
 */
export function formatUpdated(iso: string): string {
  const [, day, month, year] = new Date(iso).toUTCString().split(/[ ,]+/)
  return `${month} ${Number(day)}, ${year}`
}
