<script setup lang="ts">
import { nextTick, ref, watch } from 'vue'
import type { LabelGroupOverrides } from '../../core/composables/use-labels'
import { type UseWaitlistReturn, type WaitlistPlace, waitlistSteps } from '../composables/use-waitlist'
import { provideWaitlistFormContext, type WaitlistFormSlots } from './waitlist-form'
import type { BackendError } from '../../core/utils/backend-error'
import { focusDropped, holdsFocus, returnFocus } from '../../core/utils/focus-return'

/**
 * Join the waitlist: the address, your questions, the launch-news box
 * (unticked), then the sign-in code that proves the address, then the
 * person's place, a link to share and a way to leave. It runs the steps of
 * `useWaitlist()` and renders one slot per step (`join`, `verify`,
 * `status`), each given that object, around the parts `WaitlistJoin`,
 * `WaitlistCode` and `WaitlistPlace` (which renders `WaitlistShare`), each
 * replaced everywhere by a same-named component of the app's. A friend's
 * link the visitor came through is shown beside the form, and can be
 * dropped.
 * The logic is `useWaitlist`, so markup of your own can do the same.
 *
 * The same steps run on the sign-in page, where a new address in early
 * access lands on `<AuthForm>`'s `waitlisted` step. The `/waitlist` page
 * renders this form in early access, and follows a place by its status
 * link. Semantic markup with
 * `data-waitlist` attributes for styling.
 *
 * @example
 * ```vue
 * <WaitlistForm v-if="phase === 'early-access'" @joined="place => (position = place.position)" />
 * ```
 */
defineOptions({ name: 'WaitlistForm' })

const props = withDefaults(defineProps<{
  /** Copy for this component, over `appConfig.backend.labels.waitlist` and the translations. */
  labels?: LabelGroupOverrides<'waitlist'>
  /** Where this form is, for the Source column of the Waitlist tab (letters, digits and `. : / - _`). Default `form`. */
  source?: string
  /** What to show for each of your questions: its text, by key. Without one, the key is shown. */
  questionLabels?: Record<string, string>
  /** Where a friend's link points: this form's page. Default: the page it is on. */
  shareTo?: string
}>(), { labels: undefined, source: undefined, questionLabels: undefined, shareTo: undefined })

const emit = defineEmits({
  /** The code checked: the address is on the list, at this place. */
  'joined': (_place: WaitlistPlace) => true,
  /** The code signed the person in instead: they hold a ticket, or the app is no longer in early access. */
  'signed-in': () => true,
  /** A person left the list. */
  'left': () => true,
  /** A step failed; the reason is also on screen. */
  'error': (_error: BackendError) => true,
})

defineSlots<WaitlistFormSlots>()

const waitlist = waitlistSteps({ ...(props.source ? { source: props.source } : {}), shareTo: () => props.shareTo }, () => props.labels)

// The place part unmounts the moment the entry is gone, so the form says so
// for it, and takes the focus its button had.
const root = ref<HTMLElement | null>(null)
watch(() => waitlist.step.value, async (step, before) => {
  if (before !== 'status' || step !== 'join') return
  const hadFocus = holdsFocus(root.value)
  emit('left')
  await nextTick()
  if (hadFocus && focusDropped()) returnFocus(root.value)
})

// What a part and a slot drive the steps with: a second press while the
// first is on its way starts nothing, and each step's outcome is the form's
// event too.
const steps: UseWaitlistReturn = {
  ...waitlist,
  join: async () => {
    if (waitlist.isPending.value) return
    await waitlist.join()
    if (waitlist.error.value) emit('error', waitlist.error.value)
  },
  verify: async () => {
    if (waitlist.isPending.value) return null
    const place = await waitlist.verify()
    if (place) emit('joined', place)
    else if (waitlist.isSignedIn.value) emit('signed-in')
    else if (waitlist.error.value) emit('error', waitlist.error.value)
    return place
  },
}

provideWaitlistFormContext({
  labels: () => props.labels,
  questionLabels: () => props.questionLabels,
})
</script>

<template>
  <div
    ref="root"
    tabindex="-1"
    data-backend
    data-waitlist="root"
    :data-state="waitlist.step.value"
    :aria-busy="waitlist.isPending.value || undefined"
  >
    <slot
      v-if="waitlist.step.value === 'join'"
      name="join"
      v-bind="steps"
    >
      <WaitlistJoin :waitlist="steps" />
    </slot>
    <slot
      v-else-if="waitlist.step.value === 'verify'"
      name="verify"
      v-bind="steps"
    >
      <WaitlistCode :waitlist="steps" />
    </slot>
    <slot
      v-else
      name="status"
      v-bind="steps"
    >
      <WaitlistPlace :waitlist="steps" />
    </slot>
  </div>
</template>

<style src="./WaitlistForm.css"></style>
