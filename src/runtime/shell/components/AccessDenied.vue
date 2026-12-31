<script setup lang="ts">
import { computed, h, onMounted, ref, useId } from 'vue'
import { busyAttributes } from '../../core/a11y'
import type { BackendLabels, LabelOverrides } from '../../core/composables/use-labels'
import type { AccessDeniedReason } from '../../auth/utils/access-rules'
import { focusDropped, returnFocus } from '../../core/utils/focus-return'
import { VNodes } from '../../core/utils/vnodes'
import { useAccessDenied } from '../composables/use-access-denied'
import { type AccessDeniedSlotContext, type AccessDeniedSlots, isPlainClick } from './access-denied'
import type { BackendError } from '../../core/utils/backend-error'

/**
 * What a signed-in person sees when a page isn't open to them. It shows for
 * the page guard's 403
 * (`definePageMeta({ auth: { role, workspace, permission, feature } })`), on the
 * module's error page or your `error.vue`, or for your own refusal. It says
 * why, in the words of the rule they failed, and who is signed in. From
 * there they can go home, switch workspace when their role in this one
 * doesn't include the page, or sign in with another account, which comes back here. To write
 * your own markup, use `useAccessDenied`.
 *
 * Style it by its `data-access` attributes, or fill the slot of a region.
 * Rendered as the error page with keyboard focus dropped (the link that led
 * here is gone), it moves focus to its heading.
 *
 * @example
 * ```vue [error.vue]
 * <template>
 *   <main>
 *     <AccessDenied v-if="error.status === 403" :error="error" />
 *     <p v-else>{{ error.statusText }}</p>
 *   </main>
 * </template>
 * ```
 */
defineOptions({ name: 'AccessDenied' })

const props = withDefaults(defineProps<{
  /**
   * The error page's `error`: the guard's 403 names the rule and the page
   * in its `data`; another 403 rendered on the server, the page in its `url`.
   */
  error?: { data?: unknown, url?: string } | null
  /** The rule the person failed, over the one `error` names. */
  reason?: AccessDeniedReason
  /** Where the home link goes. Default: `redirects.afterSignIn`. */
  home?: string
  /** Copy for this component, over `appConfig.backend.labels.access` and the translations. */
  labels?: LabelOverrides<BackendLabels['access']>
}>(), { error: null, reason: undefined, home: undefined, labels: undefined })

const emit = defineEmits({
  'signed-out': () => true,
  'error': (_error: BackendError) => true,
})
defineSlots<AccessDeniedSlots>()

const denied = useAccessDenied({
  error: () => props.error,
  reason: () => props.reason,
  home: () => props.home,
  labels: () => props.labels,
  onSignedOut: () => emit('signed-out'),
  onError: error => emit('error', error),
})
const { t, rich } = denied.labels
const { email, settingsPath } = denied
/** The sentence for the rule they failed; any other 403 reads as a missing role. */
const MESSAGES = { role: 'message', workspace: 'messageWorkspace', permission: 'messagePermission', feature: 'message', banned: 'messageBanned' } as const
/** Another workspace may open the page. */
const inWorkspace = (reason: AccessDeniedReason | undefined) => reason === 'workspace' || reason === 'permission'
// The failure shows in the page and goes out as `error`: the click itself does not reject.
const switchAccount = (): Promise<void> => denied.switchAccount().catch(() => {})
const pending = denied.isPending
const failed = denied.errorText
const titleId = `${useId()}-title`
const title = ref<HTMLElement | null>(null)

function follow(event: MouseEvent, to: string): void {
  if (!isPlainClick(event)) return
  event.preventDefault()
  void denied.go(to)
}

// As the error page, it is the page: when the link that led here went away
// with focus, the heading takes it. Placed in a page, it leaves focus be.
onMounted(() => {
  if (denied.isErrorPage.value && focusDropped()) returnFocus(title.value)
})

const context = computed<AccessDeniedSlotContext>(() => ({
  reason: denied.reason.value,
  path: denied.path.value,
  home: denied.home.value,
  email: email.value,
  pending: pending.value,
  switchAccount,
}))
const signedInAs = computed(() => (email.value ? rich('signedInAs', { email: h('strong', email.value) }) : null))
</script>

<template>
  <section
    data-backend
    data-access="root"
    :aria-labelledby="titleId"
    :aria-busy="pending ? 'true' : undefined"
  >
    <h1
      :id="titleId"
      ref="title"
      data-access="title"
      tabindex="-1"
    >
      <slot
        name="header"
        v-bind="context"
      >
        {{ t('title') }}
      </slot>
    </h1>
    <div data-access="message">
      <slot v-bind="context">
        <p data-access="reason">
          {{ t(MESSAGES[context.reason ?? 'role']) }}
        </p>
        <p
          v-if="signedInAs"
          data-access="account"
        >
          <VNodes :nodes="signedInAs" />
        </p>
      </slot>
    </div>
    <div data-access="actions">
      <slot
        name="footer"
        v-bind="context"
      >
        <a
          data-access="home"
          :href="context.home"
          @click="follow($event, context.home)"
        >{{ t('home') }}</a>
        <a
          v-if="inWorkspace(context.reason) && settingsPath"
          data-access="switch-workspace"
          :href="settingsPath"
          @click="follow($event, settingsPath)"
        >{{ t('switchWorkspace') }}</a>
        <button
          v-if="email"
          data-access="switch-account"
          type="button"
          v-bind="busyAttributes(pending)"
          @click="switchAccount"
        >
          {{ pending ? t('switchingAccount') : t('switchAccount') }}
        </button>
      </slot>
    </div>
    <p
      v-if="failed"
      data-access="error"
      role="alert"
    >
      {{ failed }}
    </p>
  </section>
</template>

<style src="./AccessDenied.css"></style>
