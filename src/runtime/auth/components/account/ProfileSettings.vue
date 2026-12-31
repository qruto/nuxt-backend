<script setup lang="ts">
import { computed, nextTick, onMounted, ref, useId, watch } from 'vue'
import { useAccount } from '../../composables/use-account'
import { useProfileSettings } from '../../composables/use-profile-settings'
import type { BackendLabels, LabelOverrides } from '../../../core/composables/use-labels'
import { provideProfileSettingsContext, type ProfileSettingsSlots, type ProfileSlotContext } from './profile-settings'
import type { BackendError } from '../../../core/utils/backend-error'

/**
 * The account's profile, where a person changes their name, email address,
 * language and email choices. An address changes with two codes, one sent to
 * the current address and one to the new address. The language, which the
 * person's emails are written in, shows with `@nuxtjs/i18n` and two locales
 * or more. The identity at the top (initials, and badges for verification,
 * role and workspace) renders in the browser only, because session state
 * differs on the server. To write your own markup, use `useProfileSettings`.
 *
 * It's built from the parts `ProfileIdentity`, `ProfileNameSection`,
 * `ProfileEmailSection`, `ProfileLanguageSection` and
 * `ProfilePreferencesSection`. Style it by its `data-profile` attributes, or
 * replace a region through its slot, which receives `ProfileSlotContext`.
 */
defineOptions({ name: 'ProfileSettings' })

const props = withDefaults(defineProps<{
  /** Gate the new email before any code is sent (`true` | `false` | custom message). Default: a basic shape check. */
  validateEmail?: (email: string) => boolean | string
  showIdentity?: boolean
  /** Copy for this component, over `appConfig.backend.labels.profile` and the translations. */
  labels?: LabelOverrides<BackendLabels['profile']>
}>(), { validateEmail: undefined, showIdentity: true, labels: undefined })

const emit = defineEmits({
  'name-saved': (_name: string) => true,
  'email-changed': (_newEmail: string) => true,
  'error': (_error: BackendError) => true,
})
defineSlots<ProfileSettingsSlots>()

const account = useAccount()
const profile = useProfileSettings({
  // A getter: read on every check, so a prop that changes takes effect,
  // and without one the composable's own shape check runs.
  get validateEmail() {
    return props.validateEmail
  },
  labels: () => props.labels,
  onEmailChanged: email => emit('email-changed', email),
})
const { emailChange, preferences, message, invalid } = profile
const id = useId()
const root = ref<HTMLElement | null>(null)

// Session state differs between SSR (no session) and hydration — identity
// chrome only renders after mount.
const mounted = ref(false)
onMounted(() => {
  mounted.value = true
})

// Every failure, the address change's steps included, reaches the app.
watch(profile.error, (failure) => {
  if (failure) emit('error', failure)
})

// The actions reject: the slots and parts get ones that settle.
async function saveName(): Promise<void> {
  // A second press while the name saves does nothing; the button keeps focus (`aria-disabled`).
  try {
    if (await profile.saveName()) emit('name-saved', profile.name.value.trim())
  }
  catch {
    // The message says why, and the watch above emitted `error`.
  }
}
async function selectLanguage(code: string): Promise<void> {
  try {
    await profile.selectLanguage(code)
  }
  catch {
    // The message says why, and the watch above emitted `error`.
  }
}

// The email change replaces its form at every step. A step the person
// started (a submit, a cancel) moves focus to the new step's field, so a
// keyboard or screen-reader user lands where they type next.
let personMoved = false
// A press while a step runs does nothing: the busy buttons keep focus
// (`aria-disabled`, not `disabled`), so they refuse the press here.
const byPerson = (action: () => unknown) => async () => {
  if (emailChange.isPending.value) return
  personMoved = true
  try {
    await action()
  }
  finally {
    await nextTick()
    personMoved = false
  }
}
watch(emailChange.step, () => {
  if (!personMoved) return
  void nextTick(() => {
    root.value?.querySelector<HTMLElement>('[data-profile="section-email"] input')?.focus()
  })
})

// A refusal of the field in view marks it invalid and describes it with
// the message, which is where every refusal shows.
const messageId = `${id}-message`

const context = computed<ProfileSlotContext>(() => ({
  user: profile.user.value,
  role: profile.role.value,
  workspaceName: profile.workspaceName.value,
  initials: profile.initials.value,
  name: profile.name,
  message: message.value,
  savingName: profile.isSavingName.value,
  saveName,
  emailChange,
  preferences,
  languages: profile.languages.value,
  language: profile.language.value,
  selectLanguage,
}))

provideProfileSettingsContext({
  labels: profile.labels,
  context,
  mounted,
  id,
  messageId,
  startChange: byPerson(emailChange.start),
  confirmCurrent: byPerson(emailChange.confirmCurrent),
  verifyNew: byPerson(emailChange.verifyNew),
  cancelChange: byPerson(emailChange.reset),
  fieldState: (field, describedBy) => ({
    'aria-invalid': invalid(field) ? 'true' : undefined,
    'data-invalid': invalid(field) ? '' : undefined,
    'aria-describedby': invalid(field) && message.value ? `${describedBy} ${messageId}` : describedBy,
  }),
})
</script>

<template>
  <div
    ref="root"
    data-backend
    data-profile="root"
    :aria-busy="profile.isPending.value ? 'true' : undefined"
  >
    <slot
      v-if="showIdentity"
      name="identity"
      v-bind="context"
    >
      <ProfileIdentity :account="account" />
    </slot>
    <slot
      name="name"
      v-bind="context"
    >
      <ProfileNameSection :account="account" />
    </slot>
    <slot
      name="email"
      v-bind="context"
    >
      <ProfileEmailSection :email-change="emailChange" />
    </slot>
    <slot
      name="language"
      v-bind="context"
    >
      <ProfileLanguageSection :account="account" />
    </slot>
    <slot
      name="preferences"
      v-bind="context"
    >
      <ProfilePreferencesSection :preferences="preferences" />
    </slot>
    <!-- A failure interrupts (`alert` is implicitly assertive); a confirmation waits its turn as a polite status. -->
    <p
      v-if="message"
      :id="messageId"
      data-profile="message"
      :data-tone="message.ok ? 'ok' : 'error'"
      :role="message.ok ? 'status' : 'alert'"
      :aria-live="message.ok ? 'polite' : undefined"
    >
      {{ message.text }}
    </p>
    <slot
      name="footer"
      v-bind="context"
    />
  </div>
</template>

<style src="./ProfileSettings.css"></style>
