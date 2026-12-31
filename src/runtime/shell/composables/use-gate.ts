import { computed, type ComputedRef, effectScope, getCurrentInstance, isRef, type MaybeRefOrGetter, shallowRef, toValue, watch } from 'vue'
import { useNuxtApp } from '#imports'
import { useFeatures, type UseFeaturesReturn } from '../../billing/composables/use-features'
import { useWorkspace, type UseWorkspaceReturn } from '../../auth/composables/use-workspace'
import { usePermissions, type UsePermissionsReturn } from '../../auth/composables/use-permissions'
import { useAuthSession } from '../../auth/utils/auth-session'
import type { BackendError } from '../../core/utils/backend-error'
import { useHydrated } from '../../core/utils/hydrated'
import type { GateContent } from '../components/gate'

export type { GateContent } from '../components/gate'

/**
 * What a gate checks. A check given as a ref or a getter is named from the
 * start: while it reads `undefined` it is not known yet, and the gate
 * loads. `null`, or leaving the option out, names no check.
 */
export interface UseGateOptions {
  /** Only a signed-in account that is not banned. */
  signedIn?: MaybeRefOrGetter<boolean | null | undefined>
  /** An app-wide role, or several: any one passes. */
  role?: MaybeRefOrGetter<string | string[] | null | undefined>
  /** `true`: the session has an active workspace, which the content receives. */
  workspace?: MaybeRefOrGetter<boolean | null | undefined>
  /** What the person's role in the active workspace lets them do, as `usePermissions().can` says, or several: any one passes. */
  permission?: MaybeRefOrGetter<string | readonly string[] | null | undefined>
  /** A feature of the active workspace's plan, by its catalog key, or several: any one passes. */
  feature?: MaybeRefOrGetter<string | readonly string[] | null | undefined>
  /** A quota of the plan, by its catalog key: passes while it has room for `amount` more. */
  quota?: MaybeRefOrGetter<string | null | undefined>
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
    /** The workspace, what the person may do in it, or the plan could not be read. */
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
  /** Why the workspace or the plan could not be read, or `null`. The gate stays closed. */
  error: ComputedRef<BackendError | null>
}

/** Whether any of `value` passes `check`: one name or a list, any match. */
const anyOf = (value: string | readonly string[], check: (entry: string) => boolean) =>
  (typeof value === 'string' ? [value] : value).some(check)
/** A quota's key as words when neither the app nor the catalog names it: `team_projects` → `team projects`. */
const wordsOf = (quota: string) => quota.replace(/[_-]+/g, ' ')
/** The checks a gate can name. */
type CheckName = 'signedIn' | 'role' | 'workspace' | 'permission' | 'feature' | 'quota'
const CHECKS: readonly CheckName[] = ['signedIn', 'role', 'workspace', 'permission', 'feature', 'quota']
/** What each check reads while its value is not known yet. */
const READING = { signedIn: 'session', role: 'session', workspace: 'workspace', permission: 'workspace', feature: 'plan', quota: 'plan' } as const
/** Whether a value names a check: `null`, `undefined` and `false` name none. */
const names = (value: unknown) => value !== undefined && value !== null && value !== false
/** How many the content needs room for: a whole number, at least one, whatever the app passed. */
const neededOf = (amount: number) => Math.max(1, Number.isFinite(amount) ? Math.ceil(amount) : 1)

/**
 * `<Gate>` without its markup: whether the checks it names admit the person,
 * and while they do not, why. Naming any check also asks for a sign-in. It
 * decides what the screen shows, never what a person may do: the function
 * behind the content checks the same rule.
 *
 * A check given as a ref or a getter loads while it reads `undefined`. A
 * feature that arrives late is therefore checked when it does, and the gate
 * shows neither the content nor the fallback before. The workspace and the
 * plan are read from the first time a check names them, so a role gate
 * subscribes to no plan.
 *
 * @example
 * ```ts
 * import { useGate } from '#backend/headless'
 *
 * const { isOpen } = useGate({ feature: 'illustrations' })
 * ```
 */
export function useGate(options: UseGateOptions = {}): UseGateReturn {
  const auth = useAuthSession()
  const hydrated = useHydrated()
  const nuxtApp = useNuxtApp()

  /** A check given as a ref or a getter that reads `undefined`: named, and not known yet. */
  const unknown = () => CHECKS.find((check) => {
    const option = options[check]
    return (isRef(option) || typeof option === 'function') && toValue(option as MaybeRefOrGetter<unknown>) === undefined
  })
  const named = () => CHECKS.some(check => names(toValue(options[check])))

  // The workspace and the plan are read from the first time a check names
  // them, in a scope of this composable's own, torn down with it: a gate
  // that never names them subscribes to neither.
  const scope = effectScope()
  const workspaceRead = shallowRef<UseWorkspaceReturn | null>(null)
  const permissionsRead = shallowRef<UsePermissionsReturn | null>(null)
  const planRead = shallowRef<UseFeaturesReturn | null>(null)
  // During setup a read injects from the component, as any composable does;
  // one named later has no component to inject from, and reads the app's.
  const start = <T>(read: () => T): T => scope.run(() => (getCurrentInstance() ? read() : nuxtApp.runWithContext(read) as T))!
  watch(() => [names(toValue(options.workspace)), names(toValue(options.permission)), names(toValue(options.feature)) || names(toValue(options.quota))], ([workspace, permission, plan]) => {
    if (workspace && !workspaceRead.value) workspaceRead.value = start(useWorkspace)
    if (permission && !permissionsRead.value) permissionsRead.value = start(() => usePermissions())
    if (plan && !planRead.value) planRead.value = start(() => useFeatures())
  }, { immediate: true, flush: 'sync' })

  /** Who is signed in, and the app-wide role. */
  function session(): GateState | undefined {
    if (!hydrated.value || auth.isLoading.value) return { kind: 'loading', reading: 'session' }
    const pending = unknown()
    if (pending) return { kind: 'loading', reading: READING[pending] }
    if (named() && (!auth.isAuthenticated.value || auth.banned.value)) return { kind: 'fallback' }
    const role = toValue(options.role)
    if (names(role) && !auth.hasRole(role!)) return { kind: 'fallback' }
    return undefined
  }

  /** The active workspace. */
  function workspaceCheck(content: GateContent): GateState | undefined {
    if (!names(toValue(options.workspace))) return undefined
    const workspaces = workspaceRead.value
    // Named a moment ago: its read is on its way.
    if (!workspaces || workspaces.isLoading.value) return { kind: 'loading', reading: 'workspace' }
    const current = workspaces.current.value
    const error = workspaces.error.value
    if (!current) return error ? { kind: 'error', error } : { kind: 'fallback' }
    content.workspace = current
    return undefined
  }

  /** What the person may do in the active workspace. */
  function permissionCheck(): GateState | undefined {
    const required = toValue(options.permission)
    if (!names(required)) return undefined
    const permissions = permissionsRead.value
    // Named a moment ago: its read is on its way.
    if (!permissions || permissions.isLoading.value) return { kind: 'loading', reading: 'workspace' }
    if (permissions.error.value) return { kind: 'error', error: permissions.error.value }
    return anyOf(required!, name => permissions.can(name)) ? undefined : { kind: 'fallback' }
  }

  /** The plan's feature and quota: room left, or the refusal. */
  function planCheck(content: GateContent): GateState | undefined {
    const feature = toValue(options.feature) ?? undefined
    const quota = toValue(options.quota) ?? undefined
    if (feature === undefined && quota === undefined) return undefined
    const features = planRead.value
    // Named a moment ago: its read is on its way.
    if (!features || features.isLoading.value) return { kind: 'loading', reading: 'plan' }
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
    for (const step of [session, () => workspaceCheck(content), permissionCheck, () => planCheck(content)]) {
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
