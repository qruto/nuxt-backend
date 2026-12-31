import { computed, reactive, toValue, type ComputedRef, type MaybeRefOrGetter, type Ref } from 'vue'
import { backendError } from '../../../convex/core/errors.js'
import { useCredits } from '../../billing/composables/use-credits'
import { useMeterUnit } from '../../billing/utils/meter-unit'
import { type BackendLabels, type LabelOverrides, useLabels, type UseLabelsReturn } from '../../core/composables/use-labels'
import type { BackendError } from '../../core/utils/backend-error'
import { type ConfirmFn, type Confirmation, useConfirmation } from '../../core/utils/confirmation'
import { formatDate, formatNumber } from '../../core/utils/format'
import { useApiNamespace, withoutWarning } from '../../core/utils/namespace'
import { type IssuedSecret, useSecretSettings } from '../utils/secret-settings'
import type { SettingsMessage } from '../utils/settings-message'
import { type ApiKey, type ApiKeyOverlap, useApiKeys, type UseApiKeysReturn } from './use-api-keys'
import { useReauthentication } from './use-reauthentication'

/** What the person fills in: one draft for the three forms. */
export interface ApiKeyDraft {
  name: string
  /** The names of the permissions chosen. */
  permissions: string[]
  /** How many days the key works from now; `null` for no end. */
  days: number | null
  /** The monthly cap as typed: `''` for none. */
  monthlyCredits: number | ''
  /** How long the old secret works on, once replaced. */
  overlap: ApiKeyOverlap
}

/** The form that is open: a new key's, or the one that changes or replaces `key`. */
export type ApiKeyForm = { kind: 'create', key: null } | { kind: 'edit' | 'replace', key: ApiKey }

/** The field of the draft a refusal is about. */
export type ApiKeyField = 'name' | 'permissions' | 'days' | 'monthlyCredits'

/** A secret the page shows, until the person closes it. */
export type IssuedApiKey = IssuedSecret

export interface UseApiKeySettingsOptions {
  /** Confirm turning a key off; return `false` to abort. Default: the question waits in `confirmation`, for a dialog to answer. */
  confirm?: ConfirmFn
  /** Copy, over `appConfig.backend.labels.apiKeys` and the translations. */
  labels?: MaybeRefOrGetter<LabelOverrides<BackendLabels['apiKeys']> | undefined>
  /** A key was made. Its secret is in `issued`, and never handed on. */
  onCreated?: (id: string) => void
  /** A key was changed. */
  onUpdated?: (id: string) => void
  /** A key has a new secret. */
  onReplaced?: (id: string) => void
  /** A key was turned off. */
  onRevoked?: (id: string) => void
  /** An action failed. */
  onError?: (error: BackendError) => void
}

export interface UseApiKeySettingsReturn {
  /** The keys and what they may do: `useApiKeys()`. */
  apiKeys: UseApiKeysReturn
  /** The form that is open, or `null`. It closes by itself once its key ended. */
  form: ComputedRef<ApiKeyForm | null>
  /** What the open form holds. */
  draft: ApiKeyDraft
  /** Open the form that makes a key; close it when it is open. */
  startCreate: () => void
  /** Open the form that changes a key; close it when it is open. */
  startEdit: (key: ApiKey) => void
  /** Open the form that gives a key a new secret; close it when it is open. */
  startReplace: (key: ApiKey) => void
  /** Close the form. */
  cancel: () => void
  /** Send the open form, behind a recent sign-in. Resolves `false` when it was refused, or while an action runs. */
  submit: () => Promise<boolean>
  /** Turn a key off once confirmed. Resolves `false` when the person declined, it was refused, or while an action runs. */
  revoke: (key: ApiKey) => Promise<boolean>
  /** The secret made last, until `dismiss`, or until the account or its workspace changes. */
  issued: ComputedRef<IssuedApiKey | null>
  /** Copy the secret. Resolves `false` where the clipboard is refused; `copyState` says so too. */
  copy: () => Promise<boolean>
  /** What the last `copy` did. */
  copyState: ComputedRef<'idle' | 'copied' | 'failed'>
  /** Take the secret off the page. */
  dismiss: () => void
  /** Whether the workspace has as many working keys as it may. */
  isFull: ComputedRef<boolean>
  /** The permissions to choose from, each in the reader's words. One the person's own role doesn't hold is `beyond` them, unless the open form's key has it already: that one they may leave or take away. */
  permissionChoices: ComputedRef<{ name: string, label: string, beyond: boolean }[]>
  /** Whether the person may give a key a new secret: not for a key that may do more than they, since they would read it. */
  canReplace: (key: ApiKey) => boolean
  /** The ends to choose from, within the app's `apiKeys.maxDays`: days, or `null` for no end. */
  endChoices: ComputedRef<{ days: number | null, label: string }[]>
  /** What the old secret may do once replaced; only `none` for a stopped key, whose old secret never works again. */
  overlapChoices: ComputedRef<{ value: ApiKeyOverlap, label: string }[]>
  /** What a key may do, in the reader's words. */
  allowed: (key: ApiKey) => string[]
  /** What there is to know about a key, one phrase each: when it was made, ends and was last used, and what it spent. */
  facts: (key: ApiKey) => string[]
  /** What there is to know about the old secret of a replaced key, while it works; `null` without one. */
  oldSecret: (key: ApiKey) => string | null
  /** What a key's monthly cap counts, in the reader's words ("credits"). */
  unit: ComputedRef<string>
  /** The question turning a key off waits on, for a dialog to answer. */
  confirmation: Confirmation
  /** `true` while the keys are read. */
  isLoading: ComputedRef<boolean>
  /** `true` once the keys were read. */
  isReady: ComputedRef<boolean>
  /** Whether an action runs. */
  isPending: ComputedRef<boolean>
  /** The action that runs: `submit`, or `revoke:<id>`; `null` for none. */
  pendingAction: Readonly<Ref<string | null>>
  /** What the last action left, in the reader's language: good news, or why it failed. */
  message: ComputedRef<SettingsMessage | null>
  /** Why the last action failed, else why the keys could not be read, else `null`. */
  error: ComputedRef<BackendError | null>
  /** The field the last refusal is about, or `null`. */
  invalidField: ComputedRef<ApiKeyField | null>
  /** An id for one part of the markup, unique on the page. */
  partId: (part: string) => string
  /** The component's words. */
  labels: UseLabelsReturn<'apiKeys'>
}

const YEAR = 365
/** The ends offered, where the app's longest allows them. */
const ENDS = [30, 90, YEAR]
/** The end a new key starts with. */
const DEFAULT_END = 90
const OVERLAPS: readonly ApiKeyOverlap[] = ['none', 'day', 'week']
const FIELDS: readonly ApiKeyField[] = ['name', 'permissions', 'days', 'monthlyCredits']

/**
 * `<ApiKeySettings>` without its markup: the workspace's keys, the one form
 * that is open, the secret made last, and turning a key off. Each action
 * asks for a recent sign-in where it needs one, through
 * `<ReauthenticateDialog>`. One message says what the last action did.
 * Actions run one at a time and never reject: a failure is in `error`.
 *
 * The secret is in `issued` from the moment it is made until `dismiss`, and
 * nowhere else.
 *
 * @example
 * ```ts
 * import { useApiKeySettings } from '#backend/headless'
 *
 * const { apiKeys, form, draft, startCreate, submit, issued } = useApiKeySettings()
 * ```
 */
export function useApiKeySettings(options: UseApiKeySettingsOptions = {}): UseApiKeySettingsReturn {
  const apiKeys = useApiKeys()
  const { withReauthentication } = useReauthentication()
  const labels = useLabels('apiKeys', () => toValue(options.labels))
  const { t, locale } = labels
  const confirmation = useConfirmation(() => options.confirm)
  const words = useMeterUnit()
  // What the app's meter counts, for the cap. An app without billing has none, and no cap either.
  const credits = useApiNamespace('billing') && withoutWarning('billing', () => useCredits())
  const word = (count?: number) => words.word(credits?.unit.value, count)

  const draft = reactive<ApiKeyDraft>({ name: '', permissions: [], days: DEFAULT_END, monthlyCredits: '', overlap: 'week' })
  const isWorking = (key: ApiKey) => key.status === 'active' || key.status === 'stopped'
  const settings = useSecretSettings<ApiKey, ApiKeyField>({
    entry: (id) => {
      const key = apiKeys.keys.value?.find(one => one.id === id)
      return key && isWorking(key) ? key : undefined
    },
    fill: key => Object.assign(draft, { name: key?.name ?? '', permissions: [...(key?.permissions ?? [])], days: endFor(key), monthlyCredits: key?.monthlyCredits ?? '', overlap: key?.status === 'stopped' ? 'none' : 'week' } satisfies ApiKeyDraft),
    fields: FIELDS,
    errorMessage: failure => labels.errorMessage(failure),
    onError: failure => options.onError?.(failure),
  })
  const { toggle, act, issue, issued, note, pendingAction } = settings
  const form = computed<ApiKeyForm | null>(() => {
    const open = settings.form.value
    return open && (open.entry ? { kind: open.kind, key: open.entry } : { kind: open.kind, key: null })
  })

  const ends = computed<(number | null)[]>(() => {
    const longest = apiKeys.maxDays.value
    if (longest === undefined) return []
    if (longest === null) return [...ENDS, null]
    return [...ENDS.filter(days => days < longest), longest]
  })
  /** The end a form opens with: none for a key that has none, else the usual one, or the longest there is. */
  const endFor = (key: ApiKey | null) => (key && key.expiresAt === null && ends.value.includes(null) ? null : ends.value.includes(DEFAULT_END) ? DEFAULT_END : ends.value.at(-1) ?? null)

  /** What each form sends. */
  const senders = {
    create: async () => {
      const { days, monthlyCredits: cap } = draft
      const name = draft.name.trim()
      const key = { name, permissions: [...draft.permissions], ...(days === null ? {} : { days }), ...(cap === '' ? {} : { monthlyCredits: cap }) }
      options.onCreated?.(await issue(name, () => apiKeys.create(key)))
    },
    edit: async ({ id }: ApiKey) => {
      const name = draft.name.trim()
      const cap = apiKeys.usesCredits.value ? { monthlyCredits: draft.monthlyCredits === '' ? null : draft.monthlyCredits } : {}
      await withReauthentication(() => apiKeys.update({ id, name, permissions: [...draft.permissions], ...cap }))
      note.value = { ok: true, text: () => t('saved', { name }) }
      options.onUpdated?.(id)
    },
    replace: async ({ id, name }: ApiKey) => {
      const { days, overlap } = draft
      options.onReplaced?.(await issue(name, () => apiKeys.replace({ id, overlap, ...(days === null ? {} : { days }) })))
    },
  }

  const submit = () => settings.submit(async ({ kind, entry }) => {
    // Said before the person is asked to sign in again: the server would refuse both after it.
    if (kind !== 'replace') {
      if (!draft.name.trim()) throw backendError('invalid_input', { field: 'name', reason: 'api_key_name' })
      if (draft.permissions.length === 0) throw backendError('invalid_input', { field: 'permissions', reason: 'api_key_permissions' })
    }
    await (entry ? senders[kind](entry) : senders.create())
  })

  async function revoke(key: ApiKey): Promise<boolean> {
    if (pendingAction.value || confirmation.question.value) return false
    if (!(await confirmation.ask(t('revokeConfirm', { name: key.name })))) return false
    return act(`revoke:${key.id}`, async () => {
      await apiKeys.revoke(key.id)
      note.value = { ok: true, text: () => t('revoked', { name: key.name }) }
      // Its secret opens nothing any more.
      if (issued.value?.id === key.id) settings.dismiss()
      options.onRevoked?.(key.id)
    })
  }

  const isBeyond = (permission: string) => !apiKeys.assignable.value.includes(permission)
  const permissionChoices = computed(() => (apiKeys.permissions.value ?? []).map(({ name, label }) => ({
    name,
    label: labels.lookup(label) ?? label,
    beyond: isBeyond(name) && !form.value?.key?.permissions.includes(name),
  })))
  const day = (at: number) => formatDate(at, { dateStyle: 'medium' }, locale.value)
  const moment = (at: number) => formatDate(at, { dateStyle: 'medium', timeStyle: 'short' }, locale.value)
  const amount = (count: number) => formatNumber(count, { maximumFractionDigits: 2 }, locale.value)

  /** When a key ends, or ended. */
  function endOf(key: ApiKey): string {
    if (key.revokedAt !== null) return t('revokedOn', { date: day(key.revokedAt) })
    if (key.expiresAt === null) return t('endless')
    return t(key.status === 'expired' ? 'expired' : 'expires', { date: day(key.expiresAt) })
  }
  /** What a key spent this month: nothing to say for one without a cap that spent nothing. */
  function spentBy({ spent, monthlyCredits: cap }: ApiKey): string[] {
    if (!apiKeys.usesCredits.value) return []
    if (cap !== null) return [t('spentOf', { count: amount(spent), cap: amount(cap), unit: word(cap) })]
    return spent > 0 ? [t('spent', { count: amount(spent), unit: word(spent) })] : []
  }

  return {
    apiKeys,
    form,
    draft,
    startCreate: () => toggle('create', null),
    startEdit: key => toggle('edit', key),
    startReplace: key => toggle('replace', key),
    cancel: settings.cancel,
    submit,
    revoke,
    issued,
    copy: settings.copy,
    copyState: settings.copyState,
    dismiss: settings.dismiss,
    isFull: computed(() => (apiKeys.keys.value ?? []).filter(isWorking).length >= (apiKeys.max.value ?? Infinity)),
    permissionChoices,
    canReplace: key => !key.permissions.some(isBeyond),
    endChoices: computed(() => ends.value.map(days => ({
      days,
      label: days === null ? t('endNever') : days % YEAR === 0 ? t('endYears', { count: days / YEAR }) : t('endDays', { count: days }),
    }))),
    overlapChoices: computed(() => OVERLAPS.filter(value => value === 'none' || form.value?.key?.status !== 'stopped').map(value => ({ value, label: t(`overlaps.${value}`) }))),
    allowed: key => permissionChoices.value.filter(({ name }) => key.permissions.includes(name)).map(({ label }) => label),
    facts: key => [
      key.creator === null ? t('created', { date: day(key.createdAt) }) : t('createdBy', { date: day(key.createdAt), name: key.creator }),
      endOf(key),
      key.lastUsedAt === null ? t('neverUsed') : t('lastUsed', { date: moment(key.lastUsedAt) }),
      ...spentBy(key),
    ],
    oldSecret: ({ replaced }) => {
      if (!replaced) return null
      const { end, expiresAt, lastUsedAt } = replaced
      const date = moment(expiresAt)
      return lastUsedAt === null ? t('replacedUnused', { end, date }) : t('replacedUsed', { end, date, used: moment(lastUsedAt) })
    },
    unit: computed(() => word()),
    confirmation,
    isLoading: apiKeys.isLoading,
    isReady: apiKeys.isReady,
    isPending: settings.isPending,
    pendingAction,
    message: settings.message,
    error: computed(() => settings.failure.value ?? apiKeys.error.value),
    invalidField: settings.invalidField,
    partId: settings.partId,
    labels,
  }
}
