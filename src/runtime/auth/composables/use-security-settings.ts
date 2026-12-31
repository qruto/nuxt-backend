import { computed, type ComputedRef, type MaybeRefOrGetter, ref, type Ref, shallowRef, toValue, watch } from 'vue'
import { type BackendLabels, type LabelOverrides, useLabels, type UseLabelsReturn } from '../../core/composables/use-labels'
import { type BackendError, failureOf } from '../../core/utils/backend-error'
import { type ConfirmFn, type Confirmation, useConfirmation } from '../../core/utils/confirmation'
import { DATE_AND_TIME, formatDate } from '../../core/utils/format'
import { type SignInAlertsState, useSignInAlertsState } from '../components/account/security-alerts'
import { useAuthSession } from '../utils/auth-session'
import { type SettingsMessage, useSettingsMessage } from '../utils/settings-message'
import { type Passkey, usePasskeys, type UsePasskeysReturn } from './use-passkeys'
import { useReauthentication } from './use-reauthentication'
import { parseUserAgent } from '../../../convex/core/user-agent'
import { type SessionInfo, useSessions, type UseSessionsReturn } from './use-sessions'
import { useTwoFactor, type UseTwoFactorReturn } from './use-two-factor'

export interface UseSecuritySettingsOptions {
  /** Confirm a destructive action; return `false` to abort. Default: the question waits in `confirmation`, for a dialog to answer. */
  confirm?: ConfirmFn
  /** Copy, over `appConfig.backend.labels.security` and the translations. */
  labels?: MaybeRefOrGetter<LabelOverrides<BackendLabels['security']> | undefined>
}

export interface UseSecuritySettingsReturn {
  /** The signed-in account. */
  user: ComputedRef<Record<string, unknown> | null | undefined>
  /** The account's passkeys, and passkey-only sign-in. */
  passkeys: UsePasskeysReturn
  /** The authenticator app. */
  twoFactor: UseTwoFactorReturn
  /** The account's sessions. */
  sessions: UseSessionsReturn
  /** The account's latest sign-ins from a new device, and with its recovery code. */
  alerts: SignInAlertsState
  /** The question a destructive action waits on, for a dialog to answer. */
  confirmation: Confirmation
  /** What the last action left, in the reader's language: good news, or why it failed. */
  message: ComputedRef<SettingsMessage | null>
  /** `true` while the account, its passkeys, its authenticator app or its sessions are read. */
  isLoading: ComputedRef<boolean>
  /** `true` once all of them have been read. */
  isReady: ComputedRef<boolean>
  /** Whether an action runs. */
  isPending: ComputedRef<boolean>
  /** The key of the action that started last and still runs (`passkey:add`, `session:<id>`, …), or `null`. */
  pendingAction: ComputedRef<string | null>
  /** Whether the action of `key` runs. */
  busy: (key: string) => boolean
  /** Why the last action failed, or `null`. */
  error: ComputedRef<BackendError | null>
  /** `error` as a sentence in the reader's language, or `null`. */
  errorText: ComputedRef<string | null>
  /** The id of the passkey being renamed, or `null`. */
  editing: Ref<string | null>
  /** The name typed for it. */
  editName: Ref<string>
  /** Begin renaming a passkey. */
  startRename: (row: Passkey) => void
  /** Save the name typed, and stop renaming. */
  saveRename: (row: Passkey) => Promise<boolean>
  /** Add a passkey, behind a recent sign-in. */
  addPasskey: () => Promise<boolean>
  /** Remove a passkey once confirmed. Resolves `false` when the person declined, or while it already runs. */
  removePasskey: (row: Passkey) => Promise<boolean>
  /** Turn passkey-only sign-in on or off, behind a recent sign-in: turning it on answers a recovery code. */
  setPasskeyOnly: (on: boolean) => Promise<boolean>
  /** The recovery code turning passkey-only on answered, until the page goes or the account changes. */
  recoveryCode: Ref<string | null>
  /** Begin turning the authenticator app on, behind a recent sign-in. */
  startTwoFactor: () => Promise<boolean>
  /** The first code typed from the app. */
  twoFactorCode: Ref<string>
  /** Check `twoFactorCode` and turn the app on. */
  confirmTwoFactor: () => Promise<boolean>
  /** Turn the app off once confirmed. Resolves `false` when the person declined, or while it already runs. */
  disableTwoFactor: () => Promise<boolean>
  /** New backup codes, behind a recent sign-in. */
  regenerateBackupCodes: () => Promise<boolean>
  /** The backup codes a setup or a regeneration answered, until the page goes or the account changes. */
  backupCodes: Ref<string[] | null>
  /** Sign one session out. */
  revokeSession: (row: SessionInfo) => Promise<boolean>
  /** Sign every other session out. */
  revokeOthers: () => Promise<boolean>
  /** Sign this session out. */
  signOut: () => Promise<boolean>
  /** A passkey's name, or the words for one without. */
  passkeyName: (row: Passkey) => string
  /** A session's device in words, from its user agent. */
  deviceName: (userAgent?: string | null) => string
  /** A date and time in the reader's language. */
  date: (value: string | number | Date) => string
  /** The component's words. */
  labels: UseLabelsReturn<'security'>
}

/**
 * `<SecuritySettings>` without its markup: passkeys, the authenticator app,
 * sessions and sign-in alerts. An action asks for a recent sign-in where it
 * needs one, and for a confirmation where it destroys something. One message
 * says what the last action did. Every action resolves `false` when it did
 * not run, and rejects when it fails.
 *
 * The passkey and authenticator actions ask for a recent sign-in through
 * `<ReauthenticateDialog>`, which `<AppShell>` brings. Without either on the
 * page, they reject at once with `reauthentication_required`.
 *
 * @example
 * ```ts
 * import { useSecuritySettings } from '#backend/headless'
 *
 * const { passkeys, addPasskey, sessions, revokeOthers, message } = useSecuritySettings()
 * ```
 */
export function useSecuritySettings(options: UseSecuritySettingsOptions = {}): UseSecuritySettingsReturn {
  const auth = useAuthSession()
  const passkeys = usePasskeys()
  const sessions = useSessions()
  const twoFactor = useTwoFactor()
  const alerts = useSignInAlertsState()
  // A recent sign-in, asked for when an action needs one and the session's is older.
  const { withReauthentication } = useReauthentication()
  const labels = useLabels('security', () => toValue(options.labels))
  const { t, locale } = labels
  const { note, message } = useSettingsMessage()
  const failure = shallowRef<BackendError | null>(null)
  const running = ref<string[]>([])
  const busy = (key: string) => running.value.includes(key)
  const confirmation = useConfirmation(() => options.confirm)
  /** The actions waiting on the person's confirmation: a second press does not ask again. */
  const confirming = new Set<string>()
  const editing = ref<string | null>(null)
  const editName = ref('')
  const recoveryCode = ref<string | null>(null)
  const twoFactorCode = ref('')
  const backupCodes = ref<string[] | null>(null)

  // Codes belong to the account that asked for them: another account, or signing out, drops them.
  const accountId = () => (auth.user.value as { id?: string } | null | undefined)?.id ?? null
  watch(accountId, () => {
    recoveryCode.value = null
    backupCodes.value = null
    twoFactorCode.value = ''
  })
  /** Keep an answer only while the account that asked for it is still the signed-in one. */
  async function forSameAccount<T>(action: () => Promise<T>): Promise<T | undefined> {
    const askedFor = accountId()
    const answer = await action()
    return accountId() === askedFor ? answer : undefined
  }

  /** Ask before a destructive action, once: `false` while it runs or the question is already open. */
  async function confirmed(key: string, text: string): Promise<boolean> {
    if (busy(key) || confirming.has(key)) return false
    confirming.add(key)
    try {
      return await confirmation.ask(text)
    }
    finally {
      confirming.delete(key)
    }
  }

  /** Run one action of `key`, once (`false` while it runs): its outcome in the message, its failure kept in `error`, and thrown. */
  async function run(key: string, action: () => Promise<unknown>, okText?: () => string): Promise<boolean> {
    if (busy(key)) return false
    note.value = null
    failure.value = null
    running.value = [...running.value, key]
    try {
      await action()
      if (okText) note.value = { ok: true, text: okText }
      return true
    }
    catch (cause) {
      failure.value = failureOf(cause)
      // The sentence the composable's `error` holds for the same failure.
      note.value = { ok: false, text: () => labels.errorMessage(cause) }
      throw cause
    }
    finally {
      running.value = running.value.filter(other => other !== key)
    }
  }

  const passkeyName = (row: Passkey) => row.name || t('unnamedPasskey')

  return {
    user: auth.user as ComputedRef<Record<string, unknown> | null | undefined>,
    passkeys,
    twoFactor,
    sessions,
    alerts,
    confirmation,
    message,
    isLoading: computed(() => auth.isLoading.value || passkeys.isLoading.value || sessions.isLoading.value || alerts.isLoading.value),
    isReady: computed(() => !auth.isLoading.value && passkeys.isReady.value && sessions.isReady.value && alerts.isReady.value),
    isPending: computed(() => running.value.length > 0),
    pendingAction: computed(() => running.value.at(-1) ?? null),
    busy,
    error: computed(() => failure.value),
    errorText: computed(() => (failure.value ? labels.errorMessage(failure.value) : null)),
    editing,
    editName,
    startRename: (row) => {
      editing.value = row.id
      editName.value = row.name ?? ''
    },
    saveRename: row => run(`passkey:rename:${row.id}`, async () => {
      const name = editName.value.trim()
      if (name && name !== row.name) await passkeys.rename(row.id, name)
      editing.value = null
    }),
    addPasskey: () => run('passkey:add', () => withReauthentication(() => passkeys.add()), () => t('passkeyAdded')),
    removePasskey: async (row) => {
      const key = `passkey:remove:${row.id}`
      if (!(await confirmed(key, t('removeConfirm', { name: passkeyName(row) })))) return false
      return run(key, () => withReauthentication(() => passkeys.remove(row.id)))
    },
    setPasskeyOnly: on => run('passkey-only', async () => {
      const answer = await forSameAccount(() => withReauthentication(() => passkeys.setPasskeyOnly(on)))
      if (answer) recoveryCode.value = answer.recoveryCode
    }),
    recoveryCode,
    startTwoFactor: () => run('two-factor:start', async () => {
      const setup = await forSameAccount(() => withReauthentication(() => twoFactor.start()))
      if (!setup) return
      twoFactorCode.value = ''
      backupCodes.value = setup.backupCodes
    }),
    twoFactorCode,
    confirmTwoFactor: () => run('two-factor:confirm', async () => {
      await twoFactor.confirm(twoFactorCode.value)
      twoFactorCode.value = ''
    }, () => t('twoFactorEnabled')),
    disableTwoFactor: async () => {
      const key = 'two-factor:disable'
      if (!(await confirmed(key, t('twoFactorDisableConfirm')))) return false
      return run(key, async () => {
        await withReauthentication(() => twoFactor.disable())
        backupCodes.value = null
      }, () => t('twoFactorDisabled'))
    },
    regenerateBackupCodes: () => run('two-factor:backup-codes', async () => {
      const codes = await forSameAccount(() => withReauthentication(() => twoFactor.regenerateBackupCodes()))
      if (codes) backupCodes.value = codes
    }),
    backupCodes,
    revokeSession: row => run(`session:${row.id}`, () => sessions.revoke(row.id)),
    revokeOthers: () => run('sessions:others', () => sessions.revokeOthers(), () => t('othersRevoked')),
    signOut: () => run('sign-out', () => auth.signOut()),
    passkeyName,
    deviceName: (userAgent) => {
      const { browser, os } = parseUserAgent(userAgent)
      if (os) return t('device', { browser: browser ?? t('browser'), os })
      return browser ?? t('unknownDevice')
    },
    date: value => formatDate(value, DATE_AND_TIME, locale.value),
    labels,
  }
}
