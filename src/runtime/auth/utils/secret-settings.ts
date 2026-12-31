import { computed, onScopeDispose, ref, shallowRef, useId, watch, type ComputedRef, type Ref, type ShallowRef } from 'vue'
import { useActions } from '../../core/utils/actions'
import type { BackendError } from '../../core/utils/backend-error'
import { useReaderKey } from '../../core/utils/reader'
import { useReauthentication } from '../composables/use-reauthentication'
import { type MessageNote, type SettingsMessage, useSettingsMessage } from './settings-message'

/** A secret the page shows, until the person closes it. */
export interface IssuedSecret {
  id: string
  name: string
  secret: string
}

/** The form that is open: the one that makes an entry, or the one that changes or replaces `entry`. */
export type SecretForm<Entry> = { kind: 'create', entry: null } | { kind: 'edit' | 'replace', entry: Entry }

/** What a settings section says of its entries, for {@link useSecretSettings}. */
export interface SecretSettingsOptions<Entry, Field extends string> {
  /** The entry of an open form, by its id; `undefined` once a form makes no sense for it, which closes the form. */
  entry: (id: string) => Entry | undefined
  /** Fill the draft for a form that opens: `null` for a new entry. */
  fill: (entry: Entry | null) => void
  /** The fields of the draft a refusal may name. */
  fields: readonly Field[]
  /** A failure in the reader's language. */
  errorMessage: (error: BackendError) => string
  /** An action failed. */
  onError?: (error: BackendError) => void
}

/** What {@link useSecretSettings} holds. */
export interface SecretSettings<Entry, Field extends string> {
  form: ComputedRef<SecretForm<Entry> | null>
  /** Open a form; the one that is open closes instead. */
  toggle: (kind: SecretForm<Entry>['kind'], entry: Entry | null) => void
  cancel: () => void
  /** Run the open form's action, then close it. */
  submit: (send: (form: SecretForm<Entry>) => Promise<void>) => Promise<boolean>
  /** Run one action, one at a time: a second press does nothing, and a failure stays in `failure`. */
  act: (name: string, action: () => Promise<void>) => Promise<boolean>
  /** Make a secret behind a recent sign-in and show it, unless another account or workspace has the page by then. Resolves with the entry's id. */
  issue: (name: string, make: () => Promise<{ id: string, secret: string }>) => Promise<string>
  issued: ComputedRef<IssuedSecret | null>
  copy: () => Promise<boolean>
  copyState: ComputedRef<'idle' | 'copied' | 'failed'>
  dismiss: () => void
  note: ShallowRef<MessageNote | null>
  message: ComputedRef<SettingsMessage | null>
  isPending: ComputedRef<boolean>
  pendingAction: Readonly<Ref<string | null>>
  /** Why the last action failed. */
  failure: ComputedRef<BackendError | null>
  /** The field the last refusal is about, or `null`. */
  invalidField: ComputedRef<Field | null>
  /** An id for one part of the markup, unique on the page. */
  partId: (part: string) => string
}

/** How long "Copied" stands. */
const COPIED_MS = 3000

/**
 * What the sections share whose entries have a secret, `useApiKeySettings`
 * and `useWebhookSettings`: the one form that is open, actions that run one
 * at a time and never reject, the message the last one left, and the secret
 * made last, on the page from the moment it is made until it is closed, or
 * until another account or workspace has the page.
 *
 * @internal
 */
export function useSecretSettings<Entry extends { id: string }, Field extends string>(options: SecretSettingsOptions<Entry, Field>): SecretSettings<Entry, Field> {
  const { withReauthentication } = useReauthentication()
  const { note, message } = useSettingsMessage()
  const actions = useActions()
  const uid = useId()

  const opened = shallowRef<{ kind: SecretForm<Entry>['kind'], id: string | null } | null>(null)
  const pendingAction = ref<string | null>(null)
  const issued = shallowRef<IssuedSecret | null>(null)
  const copyState = ref<'idle' | 'copied' | 'failed'>('idle')
  let copiedTimer: ReturnType<typeof setTimeout> | undefined

  const form = computed<SecretForm<Entry> | null>(() => {
    const { kind, id } = opened.value ?? {}
    if (!kind) return null
    if (kind === 'create') return { kind, entry: null }
    const entry = options.entry(id!)
    return entry ? { kind, entry } : null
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

  function toggle(kind: SecretForm<Entry>['kind'], entry: Entry | null): void {
    if (pendingAction.value) return
    const same = form.value?.kind === kind && form.value.entry?.id === entry?.id
    cancel()
    note.value = null
    if (same) return
    options.fill(entry)
    opened.value = { kind, id: entry?.id ?? null }
  }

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
      if (!form.value) note.value = { ok: false, text: () => options.errorMessage(failure) }
      options.onError?.(failure)
    }
    return done === true
  }

  async function submit(send: (form: SecretForm<Entry>) => Promise<void>): Promise<boolean> {
    const open = form.value
    if (!open) return false
    return act('submit', async () => {
      await send(open)
      opened.value = null
    })
  }

  async function issue(name: string, make: () => Promise<{ id: string, secret: string }>): Promise<string> {
    const askedFor = reader.value
    const made = await withReauthentication(make)
    if (reader.value === askedFor) {
      dismiss()
      issued.value = { ...made, name }
    }
    return made.id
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

  return {
    form,
    toggle,
    cancel,
    submit,
    act,
    issue,
    issued: computed(() => issued.value),
    copy,
    copyState: computed(() => copyState.value),
    dismiss,
    note,
    message,
    isPending: computed(() => pendingAction.value !== null),
    pendingAction,
    failure: actions.error,
    invalidField: computed(() => {
      const field = actions.error.value?.code === 'invalid_input' ? actions.error.value.data.field : null
      return options.fields.find(name => name === field) ?? null
    }),
    partId: part => `${uid}-${part}`,
  }
}
