import { computed, type ComputedRef, isRef, type MaybeRefOrGetter, toValue } from 'vue'
import { useFeatures, type UseFeaturesReturn } from '../../billing/composables/use-features'
import { useWorkspace, type UseWorkspaceReturn } from '../../auth/composables/use-workspace'
import { useAuthSession } from '../../auth/utils/auth-session'
import { hasAnyRole } from '../../auth/utils/roles'
import type { BackendError } from '../../core/utils/backend-error'
import { useHydrated } from '../../core/utils/hydrated'
import type { GateContent } from '../components/gate'

export type { GateContent } from '../components/gate'

export interface UseGateOptions {
  /** Only a signed-in account that is not banned. */
  signedIn?: MaybeRefOrGetter<boolean | undefined>
  /** An app-wide role, or several: any one passes. */
  role?: MaybeRefOrGetter<string | string[] | undefined>
  /** `true`: the session has an active workspace. A built-in role or a list (`'owner'`, `['owner', 'admin']`): the person holds one of them there. */
  workspace?: MaybeRefOrGetter<boolean | string | readonly string[] | undefined>
  /** A feature of the active workspace's plan, by its catalog key, or several: any one passes. */
  feature?: MaybeRefOrGetter<string | readonly string[] | undefined>
  /** A quota of the plan, by its catalog key: passes while it has room for `amount` more. */
  quota?: MaybeRefOrGetter<string | undefined>
  /** How many the content needs room for, with `quota`: a whole number, at least 1 (the default). */
  amount?: MaybeRefOrGetter<number | undefined>
  /** What the quota counts, as its sentence names it. Defaults to the catalog's `description`, else its key, in words. */
  name?: MaybeRefOrGetter<string | undefined>
}

/** Where a gate's checks stand: exactly one of these at a time. */
export type GateState
  = | { kind: 'content', content: GateContent }
    /** A check is loading: the session (on the server render and until the page hydrates), the workspace, or the plan. */
    | { kind: 'loading', reading: 'session' | 'workspace' | 'plan' }
    /** A check failed. */
    | { kind: 'fallback' }
    /** The plan's features or quotas could not be read. */
    | { kind: 'error', error: BackendError }
    /** The plan has no room left on `quota` for `amount` more. */
    | { kind: 'quota', quota: string, name: string, limit: number, used: number, amount: number }

export interface UseGateReturn {
  /** Where the checks stand. */
  state: ComputedRef<GateState>
  /** Every check passed: `state` is `content`. */
  isOpen: ComputedRef<boolean>
  /** `true` while a check reads the session, the workspace or the plan. */
  isLoading: ComputedRef<boolean>
  /** Every check has what it reads: the opposite of `isLoading`. */
  isReady: ComputedRef<boolean>
  /** Why the plan's features or quotas could not be read, or `null`. The gate stays closed. */
  error: ComputedRef<BackendError | null>
}

/** Whether any of `value` passes `check`: one name or a list, any match. */
const anyOf = (value: string | readonly string[], check: (entry: string) => boolean) =>
  (typeof value === 'string' ? [value] : value).some(check)
/** A quota's key as words when neither the app nor the catalog names it: `team_projects` → `team projects`. */
const wordsOf = (quota: string) => quota.replace(/[_-]+/g, ' ')
/** Whether an option may name a check: a ref or a getter, which can name one later, or a value that names one now. */
const mayName = (option: unknown) => isRef(option) || typeof option === 'function' || (option !== undefined && option !== false)
/** How many the content needs room for: a whole number, at least one, whatever the app passed. */
const neededOf = (amount: number) => Math.max(1, Number.isFinite(amount) ? Math.ceil(amount) : 1)

/**
 * `<Gate>` without its markup: whether the checks it names admit the
 * person, and while they do not, why. Naming any check also asks for a
 * sign-in. It decides what the screen shows, never what a person may do:
 * the function behind the content checks the same rule. It reads what
 * its options may name: a ref or a getter, or a value that names a check
 * (a role check given as a value subscribes to no plan). Every value
 * follows its option, so a feature that arrives late is checked when it
 * does.
 *
 * @example
 * ```ts
 * const { isOpen } = useGate({ feature: 'illustrations' })
 * ```
 */
export function useGate(options: UseGateOptions = {}): UseGateReturn {
  const auth = useAuthSession()
  const hydrated = useHydrated()
  // Read what the options may name, set up now, since a composable reads
  // only during setup: a role gate given as a value subscribes to no plan.
  const workspaces: UseWorkspaceReturn | null = mayName(options.workspace) ? useWorkspace() : null
  const features: UseFeaturesReturn | null = mayName(options.feature) || mayName(options.quota) ? useFeatures() : null

  const named = () => Boolean(toValue(options.signedIn)) || toValue(options.role) !== undefined || (toValue(options.workspace) ?? false) !== false || toValue(options.feature) !== undefined || toValue(options.quota) !== undefined

  /** Who is signed in, and the app-wide role. */
  function session(): GateState | undefined {
    if (!hydrated.value || auth.isLoading.value) return { kind: 'loading', reading: 'session' }
    if (named() && (!auth.isAuthenticated.value || auth.banned.value)) return { kind: 'fallback' }
    const role = toValue(options.role)
    if (role !== undefined && !auth.hasRole(role)) return { kind: 'fallback' }
    return undefined
  }

  /** The active workspace, and a built-in role in it. */
  function workspaceCheck(content: GateContent): GateState | undefined {
    const required = toValue(options.workspace)
    if (required === undefined || required === false) return undefined
    // Nothing reads it (a value can't change, so this never happens): closed.
    if (!workspaces) return { kind: 'fallback' }
    if (workspaces.isLoading.value) return { kind: 'loading', reading: 'workspace' }
    const current = workspaces.current.value
    if (!current) return { kind: 'fallback' }
    if (typeof required !== 'boolean' && required !== undefined && !anyOf(required, role => hasAnyRole(workspaces.role.value, role))) return { kind: 'fallback' }
    content.workspace = current
    return undefined
  }

  /** The plan's feature and quota: room left, or the refusal. */
  function planCheck(content: GateContent): GateState | undefined {
    const feature = toValue(options.feature)
    const quota = toValue(options.quota)
    if (feature === undefined && quota === undefined) return undefined
    if (!features) return { kind: 'fallback' }
    if (features.isLoading.value) return { kind: 'loading', reading: 'plan' }
    const error = features.error.value
    if (error) return { kind: 'error', error }
    if (feature !== undefined && !anyOf(feature, key => features.has(key))) return { kind: 'fallback' }
    if (quota === undefined) return undefined
    const usage = features.quota(quota) ?? { limit: 0, used: 0 }
    const remaining = features.remaining(quota)
    const amount = neededOf(toValue(options.amount) ?? 1)
    if (remaining >= amount) {
      Object.assign(content, { limit: usage.limit, used: usage.used, remaining })
      return undefined
    }
    return {
      kind: 'quota',
      quota,
      name: toValue(options.name) ?? (usage as { description?: string }).description ?? wordsOf(quota),
      // No room left: the limit is a number.
      limit: usage.limit === 'unlimited' ? 0 : usage.limit,
      used: usage.used,
      amount,
    }
  }

  const state = computed<GateState>(() => {
    const content: GateContent = {}
    for (const step of [session, () => workspaceCheck(content), () => planCheck(content)]) {
      const refused = step()
      if (refused !== undefined) return refused
    }
    return { kind: 'content', content }
  })
  const isLoading = computed(() => state.value.kind === 'loading')
  return {
    state,
    isOpen: computed(() => state.value.kind === 'content'),
    isLoading,
    isReady: computed(() => !isLoading.value),
    error: computed(() => (state.value.kind === 'error' ? state.value.error : null)),
  }
}
