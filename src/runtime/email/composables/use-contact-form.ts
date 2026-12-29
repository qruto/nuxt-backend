import type { FunctionReference } from 'convex/server'
import { computed, type ComputedRef, inject, type MaybeRefOrGetter, ref, type Ref, toValue, useId } from 'vue'
import { ConvexAuthStateKey, useAction } from 'nuxt-convex-module/client'
import { backendError } from '../../../convex/core/errors.js'
import { CONTACT_MESSAGE_MAX, CONTACT_MESSAGE_MIN, contactProblem } from '../../../convex/email/inbound/rules.js'
import { useActiveLocale } from '../../core/utils/active-locale'
import { type BackendError, failureOf, isTransient, secondsToWait } from '../../core/utils/backend-error'
import { defineBindings } from '../../core/utils/bindings'
import { useHydrated } from '../../core/utils/hydrated'
import { useBackendNamespace } from '../../core/utils/namespace'
import { useHumanCheck } from '../../protection/composables/use-human-check'
import { type LabelGroupOverrides, useLabels, type UseLabelsReturn } from '../../core/composables/use-labels'
import { missingFunction } from '../../core/utils/missing-function'

/**
 * Where a contact form is: waiting for a message, sending one, done,
 * refused (the deployment's decision about the message), or failed on the
 * way (a limit to wait out, a service that is down, a crash).
 */
export type ContactFormState = 'ready' | 'pending' | 'sent' | 'error' | 'refused'

/** The fields a contact message is checked on. */
export type ContactField = 'name' | 'email' | 'message'

/** The functions the form reads. */
export interface ContactApiRefs {
  submitContactMessage?: FunctionReference<'action', 'public', { name?: string, email?: string, message: string, website?: string, locale?: string, human?: string | null }, { sent: true }>
}

export interface UseContactFormOptions {
  /** Override the injected `api.backend`. */
  api?: ContactApiRefs
  /** Copy for this form, over app config and the translations. */
  labels?: MaybeRefOrGetter<LabelGroupOverrides<'contact'> | undefined>
  /** Called once the deployment stored the message. */
  onSent?: () => void
  /** Called with a refusal or a failure. */
  onError?: (error: BackendError) => void
}

export interface UseContactFormReturn {
  /** Where the form is. */
  state: ComputedRef<ContactFormState>
  /** `true` while a message is on its way. */
  isPending: ComputedRef<boolean>
  /** Whether a signed-in account sends: then only the message is asked for. */
  isSignedIn: ComputedRef<boolean>
  /** The sender's name (a visitor's). */
  name: Ref<string>
  /** The address to answer (a visitor's). */
  email: Ref<string>
  /** The message, 10 to 2,000 characters. */
  message: Ref<string>
  /** The honeypot: a field people never see. Leave it empty. */
  website: Ref<string>
  /** Characters in the message so far, trimmed. */
  count: ComputedRef<number>
  /** Why the last send was refused or failed; `null` otherwise. Cleared when the next one starts. */
  error: Readonly<Ref<BackendError | null>>
  /** The field the last refusal names, when it names one. */
  errorField: ComputedRef<ContactField | null>
  /** How long to wait before another message, in seconds, after a `rate_limited` failure. */
  retryAfter: ComputedRef<number | null>
  /** Check and send the message. Resolves `true` once the deployment stored it, `false` otherwise; never rejects. */
  send: () => Promise<boolean>
  /** Clear the message and the confirmation, to write another. */
  reset: () => void
  /** What the live region says: the message is on its way, or was sent. */
  announcement: ComputedRef<string>
  /** The form's words, for markup of your own. */
  labels: UseLabelsReturn<'contact'>
  /** Attribute bindings, with the accessibility attributes and the handlers, for markup of your own. */
  bind: {
    /** The `<form>`: `data-contact="form"`, `data-state`, and the submit handler. */
    readonly root: Record<string, unknown>
    readonly nameInput: Record<string, unknown>
    readonly emailInput: Record<string, unknown>
    readonly messageInput: Record<string, unknown>
    /** The line under the message that says how long it may be and how many characters it has. */
    readonly hint: Record<string, unknown>
    /** The hidden honeypot field; render it inside an element with the `hidden` attribute. */
    readonly honeypotInput: Record<string, unknown>
    /** The submit button, `aria-disabled` while a message is on its way. */
    readonly submit: Record<string, unknown>
    /** The live region. */
    readonly status: Record<string, unknown>
    /** The refusal. */
    readonly errorText: Record<string, unknown>
  }
}

/**
 * The contact form without its markup: a name and an address for a visitor,
 * the message alone for a signed-in account (so the same form on a page
 * behind sign-in is a feedback form), the bot check, a honeypot, and the
 * deployment's refusals. `<ContactForm>` is this with the package's markup.
 * Needs `defineBackend({ email: { contact } })` in
 * `backend/backend.ts`.
 *
 * @example
 * ```vue
 * <script setup lang="ts">
 * import { useContactForm } from '#backend/headless'
 *
 * const form = useContactForm()
 * </script>
 * <template>
 *   <form v-bind="form.bind.root">
 *     <template v-if="!form.isSignedIn.value">
 *       <input v-bind="form.bind.nameInput" aria-label="Name">
 *       <input v-bind="form.bind.emailInput" aria-label="Email">
 *     </template>
 *     <textarea v-model="form.message.value" v-bind="form.bind.messageInput" />
 *     <button v-bind="form.bind.submit">Send</button>
 *     <p v-bind="form.bind.status">{{ form.announcement.value }}</p>
 *   </form>
 * </template>
 * ```
 */
export function useContactForm(options: UseContactFormOptions = {}): UseContactFormReturn {
  const labels = useLabels('contact', () => toValue(options.labels))
  const api = useBackendNamespace<ContactApiRefs>('email', 'useContactForm', options.api)
  const auth = inject(ConvexAuthStateKey, null)
  const human = useHumanCheck()
  const activeLocale = useActiveLocale()
  const run = api.submitContactMessage ? useAction(api.submitContactMessage) : null
  const id = useId() ?? `contact-${Math.random().toString(36).slice(2)}`
  const ids = { name: `${id}-name`, email: `${id}-email`, message: `${id}-message`, hint: `${id}-hint`, status: `${id}-status`, error: `${id}-error` }

  const name = ref('')
  const email = ref('')
  const message = ref('')
  const website = ref('')
  const phase = ref<ContactFormState>('ready')
  const error = ref<BackendError | null>(null)

  // The server renders the visitor's fields, so the browser's first render does too.
  const hydrated = useHydrated()
  const isSignedIn = computed(() => hydrated.value && auth?.isAuthenticated.value === true)
  const count = computed(() => message.value.trim().length)
  const errorField = computed<ContactField | null>(() => {
    const field = error.value?.code === 'invalid_input' ? error.value.data.field : null
    return field === 'name' || field === 'email' || field === 'message' ? field : null
  })
  const retryAfter = computed(() => secondsToWait(error.value))

  function fail(failure: BackendError): false {
    error.value = failure
    phase.value = isTransient(failure) ? 'error' : 'refused'
    options.onError?.(failure)
    return false
  }

  async function send(): Promise<boolean> {
    if (phase.value === 'pending') return false
    error.value = null
    const problem = contactProblem({ name: name.value, email: email.value, message: message.value }, { signedIn: isSignedIn.value })
    if (problem) return fail(failureOf(backendError('invalid_input', { field: problem.field, reason: problem.reason }, `[nuxt-backend] <ContactForm>: ${problem.field} is ${problem.reason.replace('_', ' ')}.`)))
    if (!run) return fail(failureOf(missingFunction('submitContactMessage', '<ContactForm>', 'email.contact')))
    phase.value = 'pending'
    try {
      const token = await human.token('contact', isSignedIn.value ? undefined : email.value.trim().toLowerCase())
      await run({
        message: message.value,
        ...(isSignedIn.value ? {} : { name: name.value, email: email.value }),
        ...(website.value ? { website: website.value } : {}),
        ...(activeLocale() ? { locale: activeLocale()! } : {}),
        human: token,
      })
    }
    catch (cause) {
      return fail(failureOf(cause))
    }
    phase.value = 'sent'
    message.value = ''
    options.onSent?.()
    return true
  }

  function reset() {
    message.value = ''
    error.value = null
    phase.value = 'ready'
  }

  const announcement = computed(() => phase.value === 'pending' ? labels.t('sending') : phase.value === 'sent' ? labels.t('sent') : '')
  const invalid = (field: ContactField) => (errorField.value === field ? 'true' : undefined)
  const described = (...parts: Array<string | false>) => parts.filter(Boolean).join(' ') || undefined

  const bind: UseContactFormReturn['bind'] = defineBindings({
    root: () => ({
      'data-contact': 'form',
      'data-state': phase.value,
      'aria-busy': phase.value === 'pending' || undefined,
      'novalidate': true,
      'onSubmit': (event: Event) => {
        event.preventDefault()
        void send()
      },
    }),
    nameInput: () => ({ 'id': ids.name, 'name': 'name', 'type': 'text', 'autocomplete': 'name', 'maxlength': 100, 'required': true, 'data-contact': 'input-name', 'aria-invalid': invalid('name'), 'aria-describedby': described(errorField.value === 'name' && ids.error), 'value': name.value, 'onInput': (event: Event) => { name.value = (event.target as HTMLInputElement).value } }),
    emailInput: () => ({ 'id': ids.email, 'name': 'email', 'type': 'email', 'autocomplete': 'email', 'maxlength': 254, 'required': true, 'data-contact': 'input-email', 'aria-invalid': invalid('email'), 'aria-describedby': described(errorField.value === 'email' && ids.error), 'value': email.value, 'onInput': (event: Event) => { email.value = (event.target as HTMLInputElement).value } }),
    messageInput: () => ({
      'id': ids.message,
      'name': 'message',
      'required': true,
      'minlength': CONTACT_MESSAGE_MIN,
      'maxlength': CONTACT_MESSAGE_MAX,
      'data-contact': 'input-message',
      'aria-invalid': invalid('message'),
      'aria-describedby': described(ids.hint, errorField.value === 'message' && ids.error),
      'value': message.value,
      'onInput': (event: Event) => {
        message.value = (event.target as HTMLTextAreaElement).value
      },
    }),
    honeypotInput: () => ({
      'name': 'website',
      'type': 'text',
      'tabindex': -1,
      'autocomplete': 'off',
      'aria-hidden': 'true',
      'aria-label': labels.t('trap'),
      'data-contact': 'input-trap',
      'value': website.value,
      'onInput': (event: Event) => {
        website.value = (event.target as HTMLInputElement).value
      },
    }),
    hint: () => ({ 'id': ids.hint, 'data-contact': 'hint' }),
    submit: () => ({ 'type': 'submit', 'data-contact': 'submit', 'aria-disabled': phase.value === 'pending' || undefined }),
    status: () => ({ 'id': ids.status, 'role': 'status', 'aria-live': 'polite', 'data-contact': 'status' }),
    errorText: () => ({ 'id': ids.error, 'role': 'alert', 'data-contact': 'error' }),
  })

  return {
    state: computed(() => phase.value),
    isPending: computed(() => phase.value === 'pending'),
    isSignedIn,
    name,
    email,
    message,
    website,
    count,
    error,
    errorField,
    retryAfter,
    send,
    reset,
    announcement,
    labels,
    bind,
  }
}
