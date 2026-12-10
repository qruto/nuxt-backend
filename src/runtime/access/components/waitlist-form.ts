import { inject, provide, type InjectionKey } from 'vue'
import type { LabelGroupOverrides } from '../../core/composables/use-labels'
import type { UseWaitlistReturn } from '../composables/use-waitlist'

/** What each of `<WaitlistForm>`'s slots receives: the steps' state and actions, `useWaitlist()`'s. */
export interface WaitlistFormSlots {
  /** The first step: the address, your questions and the launch-news box. */
  join: (waitlist: UseWaitlistReturn) => unknown
  /** The second step: the sign-in code. */
  verify: (waitlist: UseWaitlistReturn) => unknown
  /** The last step: the place, the link to share and Leave. */
  status: (waitlist: UseWaitlistReturn) => unknown
}

/**
 * What `<WaitlistForm>` hands its packaged parts beside the `waitlist` prop:
 * the props that shape their words. A part outside the form (the
 * `/waitlist` page renders `WaitlistPlace` alone) reads the defaults.
 *
 * @internal
 */
export interface WaitlistFormContext {
  /** The form's `labels` prop. */
  labels: () => LabelGroupOverrides<'waitlist'> | undefined
  /** The text of each of your questions, by key. */
  questionLabels: () => Record<string, string> | undefined
}

const WAITLIST_FORM_CONTEXT: InjectionKey<WaitlistFormContext> = Symbol('nuxt-backend:waitlist-form')

/** A part outside `<WaitlistForm>`: the app's words. */
const STANDALONE: WaitlistFormContext = { labels: () => undefined, questionLabels: () => undefined }

/** @internal */
export function provideWaitlistFormContext(view: WaitlistFormContext): void {
  provide(WAITLIST_FORM_CONTEXT, view)
}

/**
 * The view of the `<WaitlistForm>` a packaged part renders in, or the
 * defaults outside one.
 *
 * @internal
 */
export function injectWaitlistFormContext(): WaitlistFormContext {
  return inject(WAITLIST_FORM_CONTEXT, STANDALONE)
}
