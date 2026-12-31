import { computed, reactive, shallowRef, toValue, type ComputedRef, type MaybeRefOrGetter, type Ref } from 'vue'
import { backendError } from '../../../convex/core/errors.js'
import { WEBHOOK_TEST_EVENT, webhookName } from '../../../convex/webhooks/rules.js'
import { type BackendLabels, type LabelOverrides, useLabels, type UseLabelsReturn } from '../../core/composables/use-labels'
import type { BackendError } from '../../core/utils/backend-error'
import { type ConfirmFn, type Confirmation, useConfirmation } from '../../core/utils/confirmation'
import { formatDate, formatNumber } from '../../core/utils/format'
import { type IssuedSecret, type SecretForm, useSecretSettings } from '../utils/secret-settings'
import type { SettingsMessage } from '../utils/settings-message'
import { useReauthentication } from './use-reauthentication'
import type { OutgoingDelivery } from './use-webhook-deliveries'
import { type UseWebhooksReturn, useWebhooks, type WebhookEndpoint, type WebhookSecretOverlap } from './use-webhooks'

/** What the person fills in: one draft for the three forms. */
export interface WebhookDraft {
  /** The address, as typed. */
  url: string
  /** What listens there, as typed. */
  description: string
  /** Whether it hears everything, and what the app adds later; `events` counts otherwise. */
  everyEvent: boolean
  /** The names of the events chosen. */
  events: string[]
  /** How long the old secret works on, once replaced. */
  overlap: WebhookSecretOverlap
}

/** The form that is open: a new webhook's, or the one that changes `entry` or gives it a new secret. */
export type WebhookForm = SecretForm<WebhookEndpoint>

/** The field of the draft a refusal is about. */
export type WebhookField = 'url' | 'events'

/** How a webhook stands: `on`, `struggling` while the other system accepts nothing, or why it is off. */
export type WebhookState = 'on' | 'struggling' | NonNullable<WebhookEndpoint['off']>

export interface UseWebhookSettingsOptions {
  /** Confirm removing a webhook; return `false` to abort. Default: the question waits in `confirmation`, for a dialog to answer. */
  confirm?: ConfirmFn
  /** Copy, over `appConfig.backend.labels.webhooks` and the translations. */
  labels?: MaybeRefOrGetter<LabelOverrides<BackendLabels['webhooks']> | undefined>
  /** A webhook was added. Its secret is in `issued`, and never handed on. */
  onAdded?: (id: string) => void
  /** A webhook was changed, turned off or turned on. */
  onUpdated?: (id: string) => void
  /** A webhook has a new secret. */
  onReplaced?: (id: string) => void
  /** A webhook was removed. */
  onRemoved?: (id: string) => void
  /** An action failed. */
  onError?: (error: BackendError) => void
}

export interface UseWebhookSettingsReturn {
  /** The webhooks and the events they can hear: `useWebhooks()`. */
  webhooks: UseWebhooksReturn
  /** The form that is open, or `null`. */
  form: ComputedRef<WebhookForm | null>
  /** What the open form holds. */
  draft: WebhookDraft
  /** Open the form that adds a webhook; close it when it is open. */
  startCreate: () => void
  /** Open the form that changes a webhook; close it when it is open. */
  startEdit: (webhook: WebhookEndpoint) => void
  /** Open the form that gives a webhook a new secret; close it when it is open. */
  startReplace: (webhook: WebhookEndpoint) => void
  /** Close the form. */
  cancel: () => void
  /** Send the open form, behind a recent sign-in. Resolves `false` when it was refused, or while an action runs. */
  submit: () => Promise<boolean>
  /** Turn a webhook off; what still waited to go to it is given up. Resolves `false` when it was refused, or while an action runs. */
  turnOff: (webhook: WebhookEndpoint) => Promise<boolean>
  /** Turn a webhook on. Resolves as `turnOff` does. */
  turnOn: (webhook: WebhookEndpoint) => Promise<boolean>
  /** Send a test to a webhook, and open what was sent to it. Resolves as `turnOff` does. */
  sendTest: (webhook: WebhookEndpoint) => Promise<boolean>
  /** Remove a webhook once confirmed. Resolves `false` when the person declined too. */
  remove: (webhook: WebhookEndpoint) => Promise<boolean>
  /** The webhook whose log is open, by its id; `null` for none. */
  openLog: ComputedRef<string | null>
  /** Open what was sent to a webhook, for `useWebhookDeliveries`; close it when it is open. */
  toggleLog: (webhook: WebhookEndpoint) => void
  /** The secret made last, until `dismiss`, or until the account or its workspace changes. */
  issued: ComputedRef<IssuedSecret | null>
  /** Copy the secret. Resolves `false` where the clipboard is refused; `copyState` says so too. */
  copy: () => Promise<boolean>
  /** What the last `copy` did. */
  copyState: ComputedRef<'idle' | 'copied' | 'failed'>
  /** Take the secret off the page. */
  dismiss: () => void
  /** Whether the workspace has as many webhooks as it may. */
  isFull: ComputedRef<boolean>
  /** The events to choose from, each in the reader's words. */
  eventChoices: ComputedRef<{ type: string, label: string }[]>
  /** What the old secret may do once replaced. */
  overlapChoices: ComputedRef<{ value: WebhookSecretOverlap, label: string }[]>
  /** What a webhook is called: its description, or its host. */
  nameOf: (webhook: WebhookEndpoint) => string
  /** What a webhook hears, in the reader's words. */
  hears: (webhook: WebhookEndpoint) => string[]
  /** How a webhook stands. */
  stateOf: (webhook: WebhookEndpoint) => WebhookState
  /** What a webhook's state means and what helps, for one that is not simply on or turned off; else `null`. */
  stateHint: (webhook: WebhookEndpoint) => string | null
  /** An event in the reader's words. */
  eventLabel: (type: string) => string
  /** A delivery's date, and where it stands: its status, how its last try ended and when the next one is. */
  deliveryFacts: (delivery: OutgoingDelivery) => { date: string, status: string, detail: string }
  /** Every try of a delivery the log holds, one phrase each. */
  triesOf: (delivery: OutgoingDelivery) => string[]
  /** The question removing a webhook waits on, for a dialog to answer. */
  confirmation: Confirmation
  /** `true` while the webhooks are read. */
  isLoading: ComputedRef<boolean>
  /** `true` once the webhooks were read. */
  isReady: ComputedRef<boolean>
  /** Whether an action runs. */
  isPending: ComputedRef<boolean>
  /** The action that runs: `submit`, or `turnOff:<id>`, `turnOn:<id>`, `test:<id>` or `remove:<id>`; `null` for none. */
  pendingAction: Readonly<Ref<string | null>>
  /** What the last action left, in the reader's language: good news, or why it failed. */
  message: ComputedRef<SettingsMessage | null>
  /** Why the last action failed, else why the webhooks could not be read, else `null`. */
  error: ComputedRef<BackendError | null>
  /** The field the last refusal is about, or `null`. */
  invalidField: ComputedRef<WebhookField | null>
  /** An id for one part of the markup, unique on the page. */
  partId: (part: string) => string
  /** The component's words. */
  labels: UseLabelsReturn<'webhooks'>
}

const OVERLAPS: readonly WebhookSecretOverlap[] = ['none', 'day', 'week']

/**
 * `<WebhookSettings>` without its markup: the workspace's webhooks, the one
 * form that is open, the secret made last, and turning a webhook off and on,
 * testing and removing it. Each action asks for a recent sign-in where it
 * needs one, through `<ReauthenticateDialog>`. One message says what the last
 * action did. Actions run one at a time and never reject: a failure is in
 * `error`. What was sent to a webhook is `useWebhookDeliveries`, for the one
 * in `openLog`.
 *
 * The secret is in `issued` from the moment it is made until `dismiss`, and
 * nowhere else.
 *
 * @example
 * ```ts
 * import { useWebhookSettings } from '#backend/headless'
 *
 * const { webhooks, form, draft, startCreate, submit, issued } = useWebhookSettings()
 * ```
 */
export function useWebhookSettings(options: UseWebhookSettingsOptions = {}): UseWebhookSettingsReturn {
  const webhooks = useWebhooks()
  const { withReauthentication } = useReauthentication()
  const labels = useLabels('webhooks', () => toValue(options.labels))
  const { t, locale } = labels
  const confirmation = useConfirmation(() => options.confirm)

  const draft = reactive<WebhookDraft>({ url: '', description: '', everyEvent: true, events: [], overlap: 'day' })
  const isKnown = (type: string) => webhooks.events.value.some(event => event.type === type)
  const settings = useSecretSettings<WebhookEndpoint, WebhookField>({
    errorMessage: failure => labels.errorMessage(failure),
    onError: failure => options.onError?.(failure),
    entry: id => webhooks.webhooks.value?.find(webhook => webhook.id === id),
    // An event the app sends no more is left out: saving it would be refused.
    fill: webhook => Object.assign(draft, { url: webhook?.url ?? '', description: webhook?.description ?? '', everyEvent: !webhook?.events.length, events: webhook?.events.filter(isKnown) ?? [], overlap: 'day' } satisfies WebhookDraft),
    fields: ['url', 'events'],
  })
  const { toggle, act, issue, issued, note, pendingAction } = settings
  const log = shallowRef<string | null>(null)

  /** What the form that adds and the one that changes both send. Said before the person is asked to sign in again: the server would refuse after it. */
  function filledIn(): { url: string, events: string[], description: string } {
    const url = draft.url.trim()
    if (!URL.canParse(url)) throw backendError('invalid_input', { field: 'url' })
    if (!draft.everyEvent && draft.events.length === 0) throw backendError('invalid_input', { field: 'events' })
    return { url, events: draft.everyEvent ? [] : [...draft.events], description: draft.description.trim() }
  }

  /** What each form sends. */
  const senders = {
    create: async () => {
      const { description, ...rest } = filledIn()
      const added = { ...rest, ...(description ? { description } : {}) }
      options.onAdded?.(await issue(webhookName(added), () => webhooks.add(added)))
    },
    edit: async ({ id }: WebhookEndpoint) => {
      const { url, events, description } = filledIn()
      const name = webhookName({ url, ...(description ? { description } : {}) })
      await withReauthentication(() => webhooks.update({ id, url, events, description: description || null }))
      note.value = { ok: true, text: () => t('saved', { name }) }
      options.onUpdated?.(id)
    },
    replace: async (webhook: WebhookEndpoint) => {
      options.onReplaced?.(await issue(webhookName(webhook), () => webhooks.replaceSecret(webhook.id, draft.overlap)))
    },
  }

  /** Turn a webhook off or on, and say so. */
  const turn = (which: 'turnOff' | 'turnOn') => (webhook: WebhookEndpoint) => act(`${which}:${webhook.id}`, async () => {
    await webhooks[which](webhook.id)
    note.value = { ok: true, text: () => t(which === 'turnOff' ? 'turnedOff' : 'turnedOn', { name: webhookName(webhook) }) }
    options.onUpdated?.(webhook.id)
  })

  async function remove(webhook: WebhookEndpoint): Promise<boolean> {
    if (pendingAction.value || confirmation.question.value) return false
    const name = webhookName(webhook)
    if (!(await confirmation.ask(t('removeConfirm', { name })))) return false
    return act(`remove:${webhook.id}`, async () => {
      // Its log goes first: it would be read once more as the webhook goes.
      if (log.value === webhook.id) log.value = null
      await webhooks.remove(webhook.id)
      note.value = { ok: true, text: () => t('removed', { name }) }
      if (issued.value?.id === webhook.id) settings.dismiss()
      options.onRemoved?.(webhook.id)
    })
  }

  const stateOf = ({ off, failingSince }: WebhookEndpoint): WebhookState => off ?? (failingSince === undefined ? 'on' : 'struggling')
  const moment = (at: number) => formatDate(at, { dateStyle: 'medium', timeStyle: 'short' }, locale.value)
  const eventChoices = computed(() => webhooks.events.value.map(({ type, label }) => ({ type, label: labels.lookup(label) ?? label })))
  const eventLabel = (type: string) => (type === WEBHOOK_TEST_EVENT ? t('testEvent') : eventChoices.value.find(event => event.type === type)?.label ?? type)
  const resultOf = ({ result, status }: OutgoingDelivery['attempts'][number]) => t(`results.${result}`, { status: status ?? '' })

  return {
    webhooks,
    form: settings.form,
    draft,
    startCreate: () => toggle('create', null),
    startEdit: webhook => toggle('edit', webhook),
    startReplace: webhook => toggle('replace', webhook),
    cancel: settings.cancel,
    submit: () => settings.submit(async ({ kind, entry }) => {
      await (entry ? senders[kind](entry) : senders.create())
    }),
    turnOff: turn('turnOff'),
    turnOn: turn('turnOn'),
    sendTest: webhook => act(`test:${webhook.id}`, async () => {
      await webhooks.sendTest(webhook.id)
      log.value = webhook.id
      note.value = { ok: true, text: () => t('tested', { name: webhookName(webhook) }) }
    }),
    remove,
    openLog: computed(() => log.value),
    toggleLog: ({ id }) => {
      log.value = log.value === id ? null : id
    },
    issued,
    copy: settings.copy,
    copyState: settings.copyState,
    dismiss: settings.dismiss,
    isFull: computed(() => (webhooks.webhooks.value ?? []).length >= (webhooks.max.value ?? Infinity)),
    eventChoices,
    overlapChoices: computed(() => OVERLAPS.map(value => ({ value, label: t(`overlaps.${value}`) }))),
    nameOf: webhookName,
    hears: ({ events }) => (events.length === 0 ? [t('everyEvent')] : events.map(eventLabel)),
    stateOf,
    stateHint: (webhook) => {
      const state = stateOf(webhook)
      return state === 'on' || state === 'paused' ? null : t(`statusHints.${state}`, { date: moment(webhook.failingSince ?? 0) })
    },
    eventLabel,
    deliveryFacts: (delivery) => {
      const last = delivery.attempts.at(-1)
      return {
        date: moment(delivery.createdAt),
        status: t(`deliveryStatuses.${delivery.status}`),
        detail: [last && resultOf(last), last && delivery.nextTryAt !== undefined && t('nextTry', { date: moment(delivery.nextTryAt) })].filter(Boolean).join(' · '),
      }
    },
    triesOf: ({ attempts }) => attempts.map(attempt => `${moment(attempt.at)} · ${resultOf(attempt)} · ${formatNumber(attempt.duration / 1000, { style: 'unit', unit: 'second', unitDisplay: 'short', maximumFractionDigits: 2 }, locale.value)}`),
    confirmation,
    isLoading: webhooks.isLoading,
    isReady: webhooks.isReady,
    isPending: settings.isPending,
    pendingAction,
    message: settings.message,
    error: computed(() => settings.failure.value ?? webhooks.error.value),
    invalidField: settings.invalidField,
    partId: settings.partId,
    labels,
  }
}
