import { storageAllows, storageFromCookieHeader } from '../../../convex/auth/account/consent'
import { UPGRADE_DISMISSED_KEY } from '../../../convex/core/constants'
import type { Pack, Plan } from '../composables/use-pricing'

/** What every slot of `<UpgradePrompt>` receives. */
export interface UpgradePromptSlotContext {
  /** The feature the prompt is for, when it names one. */
  feature: string | undefined
  /**
   * The plans on sale that include it, in pricing order: empty while the
   * pricing loads, and when no plan on sale includes it.
   */
  plans: Plan[]
  /** The plan the action opens: the first of {@link UpgradePromptSlotContext.plans}. */
  plan: Plan | undefined
  /** The packs on sale that sell it for good, in catalog order. */
  packs: Pack[]
  /** The pack the action opens when no plan includes it: the first of {@link UpgradePromptSlotContext.packs}. */
  pack: Pack | undefined
  /** Where the action goes: the pricing page, on that plan (`?plan=<key>`) or else that pack (`?pack=<key>`) when there is one. */
  href: string
  /**
   * Whether the person may buy a plan: whoever manages a workspace's billing, anyone
   * with `billTo: 'user'`, and a visitor who is signed out. A member who
   * manages no billing is asked to ask one who does instead.
   */
  canManage: boolean
  /** `true` while the pricing loads. */
  isLoading: boolean
}

/**
 * `<UpgradePrompt>`'s slots; each receives {@link UpgradePromptSlotContext}.
 * `default` replaces the whole prompt, the others one region of it.
 */
export interface UpgradePromptSlots {
  default: (context: UpgradePromptSlotContext) => unknown
  /** The sentence: what the plan lacks, which plans include it, and which packs sell it for good. */
  message: (context: UpgradePromptSlotContext) => unknown
  /** The link to the pricing page, for someone who may buy a plan. */
  action: (context: UpgradePromptSlotContext) => unknown
}

/**
 * The store a dismissal is written to, per person and feature: this
 * browser's local storage once the person allowed the `preferences` purpose
 * of optional storage, else the tab's session storage, which ends with the
 * tab (src/convex/auth/account/legal.ts lists it).
 */
function store(userId: string | null): Storage | undefined {
  const lasting = typeof document !== 'undefined' && storageAllows(storageFromCookieHeader(document.cookie), 'preferences', userId)
  return lasting ? globalThis.localStorage : globalThis.sessionStorage
}

/** The dismissals one store keeps, by key: epoch ms. */
function kept(from: Storage | undefined): Record<string, number> {
  const raw = from?.getItem(UPGRADE_DISMISSED_KEY)
  const parsed = raw ? JSON.parse(raw) as unknown : null
  return parsed && typeof parsed === 'object' ? parsed as Record<string, number> : {}
}

/** When `key` was last dismissed, epoch ms, from either store: 0 for never, and when storage is unavailable. */
function dismissedAt(key: string): number {
  try {
    return Math.max(0, ...[kept(globalThis.sessionStorage)[key], kept(globalThis.localStorage)[key]].filter(at => typeof at === 'number'))
  }
  catch {
    return 0
  }
}

/** Whether a prompt dismissed under `key` is still within its cool-down. */
export function coolingDown(key: string, cooldown: number, now = Date.now()): boolean {
  const at = dismissedAt(key)
  return at > 0 && now - at < cooldown
}

/** Keep that a prompt was dismissed under `key` now, by the account signed in (`null` for a visitor); a cool-down past a year is dropped as it is written. */
export function coolDown(key: string, userId: string | null, now = Date.now()): void {
  try {
    const target = store(userId)
    const fresh = Object.fromEntries(Object.entries(kept(target)).filter(([, at]) => now - at < 365 * 24 * 60 * 60 * 1000))
    target?.setItem(UPGRADE_DISMISSED_KEY, JSON.stringify({ ...fresh, [key]: now }))
  }
  catch {
    // A browser that keeps nothing shows the prompt again next time.
  }
}
