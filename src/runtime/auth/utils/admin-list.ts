import { useDebounceFn } from '@vueuse/core'
import { type ComputedRef, readonly, ref, type Ref, shallowRef } from 'vue'
import type { UseLabelsReturn } from '../../core/composables/use-labels'
import { type BackendError, failureOf } from '../../core/utils/backend-error'
import { type SettingsMessage, useSettingsMessage } from './settings-message'

/**
 * How long a ban lasts, by the drawer's choice, in milliseconds; `forever` sends
 * no length, so the ban lasts until lifted, or as long as the app's
 * `admin.defaultBanExpiresIn` says when it sets one.
 */
export const BAN_DURATIONS = { day: 86_400_000, week: 604_800_000, month: 2_592_000_000, forever: 0 } as const

/** What both admin lists share, without markup: the search, the row open, and its actions one at a time. */
export interface AdminListState {
  /** What the person typed in the search field. */
  query: Ref<string>
  /** The search the list reads: `query`, once typing pauses or the search is submitted. */
  search: Readonly<Ref<string>>
  /** Type into the search: the list follows once typing pauses. */
  type: (value: string) => void
  /** Search for `query` now. */
  submit: () => void
  /** The id of the row open, or `null`. */
  selected: Readonly<Ref<string | null>>
  /** Open a row. */
  open: (id: string) => void
  /** Close the row open. */
  close: () => void
  /** The key of the action that runs, or `null`. */
  running: Readonly<Ref<string | null>>
  /** What the last action left, in the reader's language. */
  message: ComputedRef<SettingsMessage | null>
  /** Why the last action failed, or `null`. */
  failure: Readonly<Ref<BackendError | null>>
  /** Run one action: `false` while another runs; its outcome in `message`, its failure kept and thrown. */
  act: (key: string, action: () => Promise<unknown>, ok?: () => string) => Promise<boolean>
}

/**
 * The state both admin lists share: the search, debounced as the person
 * types, the row open, and its actions, one at a time, each saying how it
 * went in one message.
 *
 * @internal
 */
export function useAdminListState(labels: UseLabelsReturn<'admin'>): AdminListState {
  const query = ref('')
  const search = ref('')
  const apply = useDebounceFn((value: string) => {
    search.value = value
  }, 300)
  const selected = ref<string | null>(null)
  const { note, message } = useSettingsMessage()
  const running = ref<string | null>(null)
  const failure = shallowRef<BackendError | null>(null)

  async function act(key: string, action: () => Promise<unknown>, ok?: () => string): Promise<boolean> {
    if (running.value) return false
    note.value = null
    failure.value = null
    running.value = key
    try {
      await action()
      if (ok) note.value = { ok: true, text: ok }
      return true
    }
    catch (cause) {
      failure.value = failureOf(cause)
      note.value = { ok: false, text: () => labels.errorMessage(cause) }
      throw cause
    }
    finally {
      running.value = null
    }
  }

  return {
    query,
    search: readonly(search),
    type: value => void apply(value),
    submit: () => {
      search.value = query.value
    },
    selected: readonly(selected),
    open: (id) => {
      note.value = null
      selected.value = id
    },
    close: () => {
      selected.value = null
    },
    running: readonly(running),
    message,
    failure: readonly(failure) as Readonly<Ref<BackendError | null>>,
    act,
  }
}
