import { computed, type ComputedRef, getCurrentInstance, nextTick, onBeforeUnmount, onErrorCaptured, ref, type Ref, watch } from 'vue'
import { tryUseNuxtApp } from '#imports'
import { backendError } from '../../../convex/core/errors.js'
import type { StepState } from './auth-steps'

// Who asks "Confirm it's you" on a page, and what waits for the answer: the
// app's one state behind `useReauthentication` and every dialog. `<AppShell>`
// loads this file with every page, so the sign-in itself (the passkey, the
// code) stays in the composable, which loads with what asks.

/** Where a re-authentication is: choosing a passkey or a code, entering the code, then the authenticator app's, for an account with one. */
export type ReauthenticationStep = 'choose' | 'verify-code' | 'two-factor'

/** One app's re-authentication: every call of the composable and every dialog read the same. */
interface Coordinator {
  required: Ref<boolean>
  step: Ref<ReauthenticationStep>
  otp: Ref<string>
  twoFactorCode: Ref<string>
  withBackupCode: Ref<boolean>
  /** Set by the first call of the composable. */
  steps?: StepState
  waiting: Array<{ resolve: () => void, reject: (reason: unknown) => void }>
  /** The prompts on the page (dialogs, and components with `prompt: true`), oldest first: only the oldest dialog opens. */
  prompts: Ref<number[]>
  /** The app shells on the page, oldest first: the oldest brings a dialog when the page has no prompt of its own. */
  shells: Ref<number[]>
  /** How the last wait ended, for the dialog's event. */
  outcome: 'confirmed' | 'cancelled' | null
}

const coordinators = new WeakMap<object, Coordinator>()
/** Outside a Nuxt app (a unit test of a component), one for the module. */
let standalone: Coordinator | undefined

function createCoordinator(): Coordinator {
  return {
    required: ref(false),
    step: ref<ReauthenticationStep>('choose'),
    otp: ref(''),
    twoFactorCode: ref(''),
    withBackupCode: ref(false),
    waiting: [],
    prompts: ref([]),
    shells: ref([]),
    outcome: null,
  }
}

export function coordinator(): Coordinator {
  const app = tryUseNuxtApp()
  if (!app) return standalone ??= createCoordinator()
  let found = coordinators.get(app)
  if (!found) coordinators.set(app, found = createCoordinator())
  return found
}

/** Whether something on the page can ask the person: a prompt, or a shell that brings one. */
export function canAsk(state: Coordinator): boolean {
  return state.prompts.value.length > 0 || state.shells.value.length > 0
}

/** The refusal a cancelled sign-in rejects with. */
export function cancelled(): Error {
  return backendError('reauthentication_required', {}, '[nuxt-backend] The person cancelled the sign-in this action needed.')
}

/** Back to the first step, with every field empty. */
export function startOver(state: Coordinator): void {
  state.step.value = 'choose'
  state.otp.value = ''
  state.twoFactorCode.value = ''
  state.withBackupCode.value = false
}

/** Settle everything waiting, and close: resolved once confirmed, else refused. */
export function settle(state: Coordinator, outcome: 'confirmed' | 'cancelled'): void {
  const waiting = state.waiting.splice(0)
  state.outcome = outcome
  state.required.value = false
  startOver(state)
  // A step still on its way, the sign-in a cancel interrupted, is dropped.
  state.steps?.restart()
  for (const waiter of waiting) {
    if (outcome === 'confirmed') waiter.resolve()
    else waiter.reject(cancelled())
  }
}

let ids = 0

/**
 * Count the calling component in `list` while it is mounted; its id, oldest
 * lowest. When a prompt or a shell leaves the page while someone waits and
 * no prompt is left (the person navigated away from the dialog), what waits
 * is refused, as on a cancel.
 */
function register(state: Coordinator, list: Ref<number[]>): number {
  const id = ++ids
  if (!getCurrentInstance()) return id
  list.value = [...list.value, id]
  onBeforeUnmount(() => {
    list.value = list.value.filter(other => other !== id)
    if (state.prompts.value.length === 0 && state.waiting.length > 0) settle(state, 'cancelled')
  })
  return id
}

/** Count the calling component as a prompt while it is mounted: see {@link register}. */
export function registerPrompt(state: Coordinator): number {
  return register(state, state.prompts)
}

/**
 * Whether this `<ReauthenticateDialog>` is the one that opens (`active`):
 * the oldest prompt still mounted, so a page with one in its layout and one
 * in a settings component shows a single dialog. `outcome` says how the
 * last wait ended.
 *
 * @internal
 */
export function useDialogTurn(): { active: ComputedRef<boolean>, outcome: () => 'confirmed' | 'cancelled' | null } {
  const state = coordinator()
  const id = registerPrompt(state)
  return { active: computed(() => state.prompts.value[0] === id), outcome: () => state.outcome }
}

/**
 * Whether `<AppShell>` shows its own `<ReauthenticateDialog>`: while a
 * sign-in is asked for on a page with no prompt of its own, so the dialog's
 * code loads the first time one is needed and a page or a layout that mounts
 * one keeps it. The dialog stays until it has closed and given focus back.
 * One that cannot load refuses what waits, as on a cancel.
 *
 * @internal
 */
export function useShellReauthentication(): Readonly<Ref<boolean>> {
  const state = coordinator()
  const id = register(state, state.shells)
  const shown = ref(false)
  watch(state.required, async (required) => {
    if (required) {
      shown.value ||= state.prompts.value.length === 0 && state.shells.value[0] === id
      return
    }
    // The dialog closes in this same flush: it leaves after it.
    await nextTick()
    if (!state.required.value) shown.value = false
  })
  onErrorCaptured(() => {
    if (shown.value && state.prompts.value.length === 0 && state.waiting.length > 0) settle(state, 'cancelled')
  })
  return shown
}
