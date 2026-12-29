import type { FunctionReference } from 'convex/server'
import { computed, type ComputedRef, type MaybeRefOrGetter, ref, toValue, watch } from 'vue'
import { useMutation } from 'nuxt-convex-module/client'
import type { Onboarding } from '../../../convex/auth/account/index'
import { useActions } from '../../core/utils/actions'
import { useAuthSession } from '../utils/auth-session'
import type { BackendError } from '../../core/utils/backend-error'
import { useLiveQuery } from '../../core/utils/live-query'
import { combineState } from '../../core/utils/state'
import { useApiNamespace } from '../../core/utils/namespace'
import { type LabelGroupOverrides, useLabels, type UseLabelsReturn } from '../../core/composables/use-labels'

export type { Onboarding } from '../../../convex/auth/account/index'

/** The steps the package renders, in the order a new account sees them. */
export const ONBOARDING_STEPS = ['profile', 'workspace', 'teammates', 'plan'] as const

/** The functions the first run reads. */
export interface OnboardingApi {
  getOnboarding?: FunctionReference<'query', 'public', Record<string, never>, Onboarding | null>
  completeOnboarding?: FunctionReference<'mutation', 'public', Record<string, never>, Onboarding>
}

export interface UseOnboardingOptions {
  /** Override the injected `api.backend`. */
  api?: OnboardingApi
  /**
   * The steps in order: the built-in ones by name (`profile`, `workspace`,
   * `teammates`, `plan`) and your own by the name of the slot that renders
   * them. Default: the four built-in steps.
   */
  steps?: MaybeRefOrGetter<readonly string[]>
  /** Copy for the first run, over app config and the translations. */
  labels?: MaybeRefOrGetter<LabelGroupOverrides<'onboarding'> | undefined>
  /** Called once the first run was stamped as finished (completed or skipped). */
  onDone?: () => void
}

export interface UseOnboardingReturn {
  /** The steps in order, without repeats. */
  steps: ComputedRef<string[]>
  /** The step the person is on; `null` when there are none. */
  step: ComputedRef<string | null>
  /** The current step's place, from 0. */
  index: ComputedRef<number>
  /** How many steps there are. */
  total: ComputedRef<number>
  /** The current step is the first. */
  isFirst: ComputedRef<boolean>
  /** The current step is the last: `next()` finishes the first run. */
  isLast: ComputedRef<boolean>
  /** When the account finished or skipped the first run, epoch ms. `null` while it has not, `undefined` while that is read (and while the app's api is not generated). */
  onboardedAt: ComputedRef<number | null | undefined>
  /** Whether the account finished or skipped the first run; `undefined` while that is read. */
  isOnboarded: ComputedRef<boolean | undefined>
  /** The first run was finished in this visit. */
  isDone: ComputedRef<boolean>
  /** `true` until the state of the account is read. */
  isLoading: ComputedRef<boolean>
  /** `true` once the first read has landed without an error, telling "nothing yet" from "nothing". */
  isReady: ComputedRef<boolean>
  /** `true` while the first run is being stamped. */
  isPending: ComputedRef<boolean>
  /** Why stamping the first run failed, or why the state could not be read; `null` otherwise. */
  error: ComputedRef<BackendError | null>
  /** The name of a step as a person reads it: the `stepNames` label of a built-in step or one you gave, else the name in words. */
  stepName: (step: string) => string
  /** Move to the next step; on the last one, finish. Resolves `true` unless finishing failed. */
  next: () => Promise<boolean>
  /** Leave the current step as it is and move on; on the last one, finish. Resolves like `next`. */
  skip: () => Promise<boolean>
  /** Go back one step. */
  back: () => void
  /** Go to a step by its name. */
  goTo: (step: string) => void
  /** End the first run now: stamps `onboardedAt` once and keeps the first time on a second call. Resolves `true` once stamped, `false` when it failed; never rejects. */
  finish: () => Promise<boolean>
  /** What the live region says: where the person is, as "Step 2 of 4: Your workspace". */
  announcement: ComputedRef<string>
  /** The first run's words, for markup of your own. */
  labels: UseLabelsReturn<'onboarding'>
}

/** A step name in words: `first-strip` reads "First strip". */
function plainStep(step: string): string {
  const words = step.replace(/[-_]+/g, ' ').trim()
  return words.charAt(0).toUpperCase() + words.slice(1)
}

/**
 * The first run at `/welcome` without its markup: the steps in order, where
 * the person is, moving between them, and the stamp that ends it. Needs
 * `getOnboarding` and `completeOnboarding` of
 * `backend/backend.ts`. `useOnboardingFlow` is this with the package's steps, which `<OnboardingFlow>` renders.
 *
 * @example
 * ```vue
 * <script setup lang="ts">
 * const onboarding = useOnboarding({ steps: ['profile', 'genre'], onDone: () => navigateTo('/studio') })
 * </script>
 * <template>
 *   <GenrePicker v-if="onboarding.step.value === 'genre'" @picked="onboarding.next()" />
 *   <button type="button" @click="onboarding.skip()">Skip</button>
 * </template>
 * ```
 */
export function useOnboarding(options: UseOnboardingOptions = {}): UseOnboardingReturn {
  const api = options.api ?? useApiNamespace<OnboardingApi>('account') ?? {}
  const labels = useLabels('onboarding', () => toValue(options.labels))
  const auth = useAuthSession()
  const signedOut = computed(() => !auth.isAuthenticated.value)

  const read = useLiveQuery(api.getOnboarding, () => (signedOut.value ? 'skip' : {}))
  const runComplete = api.completeOnboarding ? useMutation(api.completeOnboarding) : null
  const actions = useActions({ signedOut: () => signedOut.value })
  const { isPending, run } = actions

  const steps = computed(() => [...new Set((toValue(options.steps) ?? ONBOARDING_STEPS).map(step => step.trim()).filter(Boolean))])
  // The step is held by name: the list may change under it (the plan step comes once something is on sale).
  const current = ref<string | null>(steps.value[0] ?? null)
  // A step that leaves the list hands over to the one in its place.
  watch(steps, (list, before) => {
    if (current.value !== null && list.includes(current.value)) return
    const at = current.value === null ? 0 : before.indexOf(current.value)
    current.value = list[Math.min(at, list.length - 1)] ?? null
  }, { flush: 'sync' })
  const finished = ref(false)

  const step = computed(() => current.value)
  const index = computed(() => (current.value === null ? 0 : Math.max(steps.value.indexOf(current.value), 0)))
  const total = computed(() => steps.value.length)
  const isLast = computed(() => index.value >= total.value - 1)
  const onboardedAt = computed<number | null | undefined>(() => {
    if (signedOut.value || !api.getOnboarding) return undefined
    const state = read.data.value
    return state === undefined || state === null ? undefined : state.onboardedAt
  })

  const stepName = (name: string): string => labels.lookup(`onboarding.stepNames.${name}`) ?? plainStep(name)

  async function finish(): Promise<boolean> {
    if (finished.value) return true
    if (isPending.value) return false
    if (!runComplete) {
      // Nothing to stamp: the person still leaves the first run.
      finished.value = true
      options.onDone?.()
      return true
    }
    const stamped = await run(async () => {
      await runComplete({})
      return true
    }, { silent: true }).catch(() => false)
    if (stamped !== true) return false
    finished.value = true
    options.onDone?.()
    return true
  }

  async function next(): Promise<boolean> {
    if (isLast.value) return finish()
    current.value = steps.value[index.value + 1]!
    return true
  }

  const combined = combineState({ reads: [read], session: auth, actions: actions })
  return {
    steps,
    step,
    index,
    total,
    isFirst: computed(() => index.value === 0),
    isLast,
    onboardedAt,
    isOnboarded: computed(() => (onboardedAt.value === undefined ? undefined : onboardedAt.value !== null)),
    isDone: computed(() => finished.value),
    isLoading: combined.isLoading,
    isReady: combined.isReady,
    isPending,
    error: combined.error,
    stepName,
    next,
    skip: next,
    back: () => {
      current.value = steps.value[Math.max(index.value - 1, 0)] ?? null
    },
    goTo: (name) => {
      if (steps.value.includes(name)) current.value = name
    },
    finish,
    announcement: computed(() => (step.value === null ? '' : `${labels.t('progress', { current: index.value + 1, total: total.value })}: ${stepName(step.value)}`)),
    labels,
  }
}
