import type { FunctionReference } from 'convex/server'
import { computed, type ComputedRef, inject, ref, watch } from 'vue'
import { ConvexAuthStateKey, useAction, useMutation } from 'nuxt-convex-module/client'
import type {
  AnnouncementRow,
  AdminAnnouncements,
  Announcement,
  PublishAnnouncementInput,
} from '../../../convex/email/announcements/index'
import { useAuthSession } from '../../auth/utils/auth-session'
import { useActions } from '../../core/utils/actions'
import type { BackendError } from '../../core/utils/backend-error'
import { diagnostics } from '../../core/utils/diagnostics'
import { useLiveQuery } from '../../core/utils/live-query'
import { missingFunction } from '../../core/utils/missing-function'
import { combineState } from '../../core/utils/state'
import { useApiNamespace, useBackendNamespace } from '../../core/utils/namespace'
import { useNowPast } from '../../core/utils/tick'

export type {
  AnnouncementAudience,
  AnnouncementRow,
  AdminAnnouncements,
  Announcement,
  PublishAnnouncementInput,
} from '../../../convex/email/announcements/index'

/** The announcement functions `backend/backend.ts` deploys. */
export interface AnnouncementsApiRefs {
  listAnnouncements?: FunctionReference<'query', 'public', Record<string, never>, Announcement[]>
  dismissAnnouncement?: FunctionReference<'mutation', 'public', { id: string }, null>
  getAdminAnnouncements?: FunctionReference<'query', 'public', Record<string, never>, AdminAnnouncements>
  publishAnnouncement?: FunctionReference<'mutation', 'public', PublishAnnouncementInput, { id: string }>
  endAnnouncement?: FunctionReference<'mutation', 'public', { id: string }, { ended: boolean }>
  previewAnnouncement?: FunctionReference<'mutation', 'public', { id: string }, { emailId: string | null }>
  sendAnnouncement?: FunctionReference<'action', 'public', { id: string, scheduledAt?: number }, { sendAt: number | null }>
  cancelAnnouncement?: FunctionReference<'action', 'public', { id: string }, { cancelled: boolean }>
}

export interface UseAnnouncementsOptions {
  /** Override the injected `api.backend`. */
  api?: AnnouncementsApiRefs
}

export interface UseAnnouncementsReturn {
  /** The announcements the person sees now, the newest first, live: `[]` signed out, while they load, and while the app's api is not generated. */
  announcements: ComputedRef<Announcement[]>
  /** `true` while a dismissal is saved. */
  isPending: ComputedRef<boolean>
  /** Why the last dismissal failed, else `null`. */
  error: ComputedRef<BackendError | null>
  /** Dismiss one announcement: it goes at once, and stays dismissed for the person. Rejects on failure. */
  dismiss: (id: string) => Promise<void>
  /** Where an announcement's link goes: its path on the app, or its `https:` URL; and whether it leaves the app. */
  linkOf: (announcement: Announcement) => { href: string, external: boolean } | null
}

/**
 * The announcements an administrator published that the signed-in person
 * has not dismissed, live: what `<BackendNotices>`' `announcement` notice
 * shows. A new one appears without a reload; a dismissed one goes at once
 * and stays gone for the person on every device.
 *
 * @example
 * ```vue
 * <script setup lang="ts">
 * const { announcements, dismiss } = useAnnouncements()
 * </script>
 * <template>
 *   <p v-for="item in announcements" :key="item.id">
 *     {{ item.message }} <button @click="dismiss(item.id)">Dismiss</button>
 *   </p>
 * </template>
 * ```
 */
export function useAnnouncements(options: UseAnnouncementsOptions = {}): UseAnnouncementsReturn {
  // The notice renders on every page: an app without announcements reads nothing, and says nothing.
  const api = options.api ?? useApiNamespace<AnnouncementsApiRefs>('email') ?? {}
  const auth = inject(ConvexAuthStateKey, null)
  const signedOut = computed(() => auth == null || !auth.isAuthenticated.value)
  const read = useLiveQuery(api.listAnnouncements, () => (signedOut.value ? 'skip' : {}))
  const runDismiss = api.dismissAnnouncement ? useMutation(api.dismissAnnouncement) : null
  const actions = useActions({ signedOut: () => signedOut.value })
  const { isPending, run } = actions
  const failure = actions.error
  // Dismissed in this page: gone before the read catches up.
  const dismissed = ref<string[]>([])
  // The frame that shows them outlives a change of account, and what one person dismissed is not the next one's.
  const { user } = useAuthSession()
  watch(() => (user.value as { id?: string } | null)?.id, () => {
    dismissed.value = []
  })
  // An expiry changes nothing in the database, so no read says it.
  const now = useNowPast(() => (read.data.value ?? []).map(item => item.expiresAt))

  return {
    announcements: computed(() => {
      if (signedOut.value) return []
      return (read.data.value ?? []).filter(item => item.expiresAt > now.value && !dismissed.value.includes(item.id))
    }),
    isPending,
    error: computed(() => failure.value),
    dismiss: id => run(async () => {
      if (!runDismiss) throw missingFunction('dismissAnnouncement', 'useAnnouncements()')
      dismissed.value = [...dismissed.value, id]
      try {
        await runDismiss({ id })
      }
      catch (error) {
        dismissed.value = dismissed.value.filter(other => other !== id)
        throw error
      }
    }),
    linkOf: (announcement) => {
      const url = announcement.link?.url
      if (!url) return null
      return { href: url, external: !url.startsWith('/') }
    },
  }
}

export interface UseAdminAnnouncementsOptions {
  /** Override the injected `api.backend`. */
  api?: AnnouncementsApiRefs
}

export interface UseAdminAnnouncementsReturn {
  /** The Announcements tab's data, live. `null` for a caller who is no administrator, `undefined` while it is read. */
  console: ComputedRef<AdminAnnouncements | null | undefined>
  /** The announcements, newest first. */
  announcements: ComputedRef<AnnouncementRow[]>
  isLoading: ComputedRef<boolean>
  /** `true` once the first read has landed without an error, telling "nothing yet" from "nothing". */
  isReady: ComputedRef<boolean>
  /** `true` while a change runs. */
  isPending: ComputedRef<boolean>
  /** Why the last change failed, else why the read failed (`forbidden` for a caller who is no administrator), else `null`. */
  error: ComputedRef<BackendError | null>
  /** Publish an announcement: its notice shows at once. Takes a recent sign-in. Resolves its id; rejects on failure. */
  publish: (input: PublishAnnouncementInput) => Promise<string>
  /** End a notice before it expires. Takes a recent sign-in. */
  end: (id: string) => Promise<boolean>
  /** Email yourself the broadcast, through the transactional path (test mode outside production). Resolves with the email's id, `null` when nothing was sent. */
  preview: (id: string) => Promise<string | null>
  /** Send the broadcast now, or at `scheduledAt`. Refused outside production. Takes a recent sign-in. Resolves with when it goes out, `null` when it was cancelled meanwhile. */
  send: (id: string, scheduledAt?: number) => Promise<number | null>
  /** Cancel a broadcast that has not gone out. Takes a recent sign-in. Resolves `false` when it already has. */
  cancel: (id: string) => Promise<boolean>
}

/**
 * The admin console's Announcements tab, as data: every announcement with
 * its notice and its broadcast, and the changes an administrator makes,
 * through `backend/backend.ts`. Every change is an administrator's in person
 * and takes a recent sign-in (`useReauthentication().withReauthentication`
 * asks for one).
 */
export function useAdminAnnouncements(options: UseAdminAnnouncementsOptions = {}): UseAdminAnnouncementsReturn {
  const api = useBackendNamespace<AnnouncementsApiRefs>('email', 'useAdminAnnouncements', options.api)
  const auth = inject(ConvexAuthStateKey, null)
  const signedOut = computed(() => auth == null || !auth.isAuthenticated.value)
  const authLoading = computed(() => auth != null && auth.isLoading.value)
  const read = useLiveQuery(api.getAdminAnnouncements, () => (signedOut.value ? 'skip' : {}))
  const actions = useActions({ signedOut: () => signedOut.value })
  const { isPending, run } = actions
  const missing = (name: string): never => {
    throw missingFunction(name, 'useAdminAnnouncements()')
  }
  const warn = (ref: unknown, name: string) => {
    if (!ref && diagnostics.enabled) console.warn(missingFunction(name, 'useAdminAnnouncements()').message)
  }
  warn(api.publishAnnouncement, 'publishAnnouncement')
  const publish = api.publishAnnouncement ? useMutation(api.publishAnnouncement) : null
  const end = api.endAnnouncement ? useMutation(api.endAnnouncement) : null
  const preview = api.previewAnnouncement ? useMutation(api.previewAnnouncement) : null
  const send = api.sendAnnouncement ? useAction(api.sendAnnouncement) : null
  const cancel = api.cancelAnnouncement ? useAction(api.cancelAnnouncement) : null

  const data = computed(() => {
    if (authLoading.value) return undefined
    if (signedOut.value || read.error.value?.code === 'forbidden') return null
    return read.data.value
  })
  const state = combineState({ reads: [read], session: { isLoading: authLoading }, actions: actions, refusalFirst: true })
  return {
    console: data,
    announcements: computed(() => data.value?.announcements ?? []),
    isLoading: state.isLoading,
    isReady: state.isReady,
    isPending,
    error: state.error,
    publish: input => run(async () => (publish ?? missing('publishAnnouncement'))(input).then(result => result.id)),
    end: id => run(async () => (end ?? missing('endAnnouncement'))({ id }).then(result => result.ended)),
    preview: id => run(async () => (preview ?? missing('previewAnnouncement'))({ id }).then(result => result.emailId)),
    send: (id, scheduledAt) => run(async () => (send ?? missing('sendAnnouncement'))({ id, ...(scheduledAt !== undefined ? { scheduledAt } : {}) }).then(result => result.sendAt)),
    cancel: id => run(async () => (cancel ?? missing('cancelAnnouncement'))({ id }).then(result => result.cancelled)),
  }
}
