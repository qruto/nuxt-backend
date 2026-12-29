import type { ComputedRef } from 'vue'
import { useApiNamespace } from '../../core/utils/namespace'
import { useShownFirst } from '../utils/shown-first'
import { type BackendNotice, NOTICE_ORDER } from '../components/notices'

export type { BackendNotice } from '../components/notices'

/** The notices that read billing: an app without the `billing` key has nothing for them. */
const BILLING_NOTICES: ReadonlySet<BackendNotice> = new Set(['past-due', 'low-credits', 'gift'])

export interface UseBackendNoticesReturn {
  /**
   * Whether this region is the one the page shows: the first mounted of
   * the app's. A region in the app's layout and the one a ready-made page's
   * frame places would otherwise both show; the next takes over when the
   * first goes.
   */
  isShown: ComputedRef<boolean>
  /** The notices the app can show, most important first, without billing's in an app that has none: each shows while its own state says so. */
  notices: readonly BackendNotice[]
}

/**
 * `<BackendNotices>` without its markup: whether this notice region is the
 * one the page shows, and the order its notices come in. It reads no
 * notice's state, so it has nothing to load and nothing that fails. Each notice is its own component and
 * reads its own state. Markup of your own reads the public ones directly:
 * `useAnnouncements` for an announcement, `useBilling` for a past-due plan,
 * `useGifts` for a gift, `useCredits` for a low balance, `useAccount` for a scheduled
 * deletion.
 *
 * @example
 * ```ts
 * import { useBackendNotices } from '#backend/headless'
 *
 * const { isShown, notices } = useBackendNotices()
 * ```
 */
export function useBackendNotices(): UseBackendNoticesReturn {
  const sells = useApiNamespace('billing') !== undefined
  return { isShown: useShownFirst('notices'), notices: sells ? NOTICE_ORDER : NOTICE_ORDER.filter(notice => !BILLING_NOTICES.has(notice)) }
}
