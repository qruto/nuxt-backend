import { computed, onScopeDispose, reactive, ref, shallowRef, toValue, useId, watch, type ComputedRef, type MaybeRefOrGetter, type Ref } from 'vue'
import { backendError } from '../../../convex/core/errors.js'
import { useCredits } from '../../billing/composables/use-credits'
import { useMeterUnit } from '../../billing/utils/meter-unit'
import { type BackendLabels, type LabelOverrides, useLabels, type UseLabelsReturn } from '../../core/composables/use-labels'
import { useActions } from '../../core/utils/actions'
import type { BackendError } from '../../core/utils/backend-error'
import { type ConfirmFn, type Confirmation, useConfirmation } from '../../core/utils/confirmation'
import { formatDate, formatNumber } from '../../core/utils/format'
import { useApiNamespace, withoutWarning } from '../../core/utils/namespace'
import { useReaderKey } from '../../core/utils/reader'
import { type SettingsMessage, useSettingsMessage } from '../utils/settings-message'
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
export interface IssuedApiKey {
  id: string
  name: string
  secret: string
}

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
const FIELDS: readonly string[] = ['name', 'permissions', 'days', 'monthlyCredits'] satisfies ApiKeyField[]
/** How long "Copied" stands. */
const COPIED_MS = 3000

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
  const { note, message } = useSettingsMessage()
  const confirmation = useConfirmation(() => options.confirm)
  const actions = useActions()
  const words = useMeterUnit()
  // What the app's meter counts, for the cap. An app without billing has none, and no cap either.
  const credits = useApiNamespace('billing') && withoutWarning('billing', () => useCredits())
  const word = (count?: number) => words.word(credits?.unit.value, count)
  const uid = useId()

  const opened = shallowRef<{ kind: ApiKeyForm['kind'], id: string | null } | null>(null)
  const draft = reactive<ApiKeyDraft>({ name: '', permissions: [], days: DEFAULT_END, monthlyCredits: '', overlap: 'week' })
  const pendingAction = ref<string | null>(null)
  const issued = shallowRef<IssuedApiKey | null>(null)
  const copyState = ref<'idle' | 'copied' | 'failed'>('idle')
  let copiedTimer: ReturnType<typeof setTimeout> | undefined

  const isWorking = (key: ApiKey) => key.status === 'active' || key.status === 'stopped'
  const form = computed<ApiKeyForm | null>(() => {
    const { kind, id } = opened.value ?? {}
    if (!kind) return null
    if (kind === 'create') return { kind, key: null }
    const key = apiKeys.keys.value?.find(one => one.id === id)
    return key && isWorking(key) ? { kind, key } : null
  })

  const cancel = () => {
    opened.value = null
    actions.clear()
  }
  const dismiss = () => {
    issued.value = null
    copyState.value = 'idle'
    clearTimeout(copiedTimer)
  }
  onScopeDispose(dismiss)
  // A secret, and a form half filled in, belong to one account and one workspace.
  const reader = useReaderKey()
  watch(reader, () => {
    dismiss()
    cancel()
    note.value = null
  })

  const ends = computed<(number | null)[]>(() => {
    const longest = apiKeys.maxDays.value
    if (longest === undefined) return []
    if (longest === null) return [...ENDS, null]
    return [...ENDS.filter(days => days < longest), longest]
  })
  /** The end a form opens with: none for a key that has none, else the usual one, or the longest there is. */
  const endFor = (key: ApiKey | null) => (key && key.expiresAt === null && ends.value.includes(null) ? null : ends.value.includes(DEFAULT_END) ? DEFAULT_END : ends.value.at(-1) ?? null)

  /** Open a form with what its key holds; the one that is open closes instead. */
  function toggle(kind: ApiKeyForm['kind'], key: ApiKey | null): void {
    if (pendingAction.value) return
    const same = form.value?.kind === kind && form.value.key?.id === key?.id
    cancel()
    note.value = null
    if (same) return
    Object.assign(draft, { name: key?.name ?? '', permissions: [...(key?.permissions ?? [])], days: endFor(key), monthlyCredits: key?.monthlyCredits ?? '', overlap: key?.status === 'stopped' ? 'none' : 'week' } satisfies ApiKeyDraft)
    opened.value = { kind, id: key?.id ?? null }
  }

  /** Run one action, one at a time: a second press does nothing, and a failure stays in `error`. */
  async function act(name: string, action: () => Promise<void>): Promise<boolean> {
    if (pendingAction.value) return false
    pendingAction.value = name
    note.value = null
    const done = await actions.attempt(async () => {
      await action()
      return true
    })
    pendingAction.value = null
    const failure = actions.error.value
    if (failure && !done) {
      if (!form.value) note.value = { ok: false, text: () => labels.errorMessage(failure) }
      options.onError?.(failure)
    }
    return done === true
  }

  /** Show a secret, unless another account or workspace has the page by now. */
  async function issue(name: string, make: () => Promise<{ id: string, secret: string }>): Promise<string> {
    const askedFor = reader.value
    const made = await withReauthentication(make)
    if (reader.value === askedFor) {
      dismiss()
      issued.value = { ...made, name }
    }
    return made.id
  }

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

  async function submit(): Promise<boolean> {
    const open = form.value
    if (!open) return false
    return act('submit', async () => {
      // Said before the person is asked to sign in again: the server would refuse both after it.
      if (open.kind !== 'replace') {
        if (!draft.name.trim()) throw backendError('invalid_input', { field: 'name', reason: 'api_key_name' })
        if (draft.permissions.length === 0) throw backendError('invalid_input', { field: 'permissions', reason: 'api_key_permissions' })
      }
      await (open.key ? senders[open.kind](open.key) : senders.create())
      opened.value = null
    })
  }

  async function revoke(key: ApiKey): Promise<boolean> {
    if (pendingAction.value || confirmation.question.value) return false
    if (!(await confirmation.ask(t('revokeConfirm', { name: key.name })))) return false
    return act(`revoke:${key.id}`, async () => {
      await apiKeys.revoke(key.id)
      note.value = { ok: true, text: () => t('revoked', { name: key.name }) }
      // Its secret opens nothing any more.
      if (issued.value?.id === key.id) dismiss()
      options.onRevoked?.(key.id)
    })
  }

  async function copy(): Promise<boolean> {
    if (!issued.value) return false
    clearTimeout(copiedTimer)
    try {
      await navigator.clipboard.writeText(issued.value.secret)
      copyState.value = 'copied'
      copiedTimer = setTimeout(() => (copyState.value = 'idle'), COPIED_MS)
      return true
    }
    catch {
      copyState.value = 'failed'
      return false
    }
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
    cancel,
    submit,
    revoke,
    issued: computed(() => issued.value),
    copy,
    copyState: computed(() => copyState.value),
    dismiss,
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
    isPending: computed(() => pendingAction.value !== null),
    pendingAction,
    message,
    error: computed(() => actions.error.value ?? apiKeys.error.value),
    invalidField: computed(() => {
      const field = actions.error.value?.code === 'invalid_input' ? actions.error.value.data.field : null
      return typeof field === 'string' && FIELDS.includes(field) ? field as ApiKeyField : null
    }),
    partId: part => `${uid}-${part}`,
    labels,
  }
}
