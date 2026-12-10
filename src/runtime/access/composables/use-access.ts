import type { DefaultFunctionArgs, FunctionReference } from 'convex/server'
import { computed, inject, ref, watch, type ComputedRef, type Ref } from 'vue'
import { useRoute } from '#imports'
import { ConvexAuthStateKey, useMutation } from 'nuxt-convex-module/client'
import type { AccessConsole, AccessPhaseState, AdmitResult, MemberTicket } from '../../../convex/access/index'
import type { AccessPhase, InviteKind, InviteStatus } from '../../../convex/access/tickets'
import { normalizeShareCode } from '../../../convex/billing/referrals/rules'
import { useActions } from '../../core/utils/actions'
import type { BackendError } from '../../core/utils/backend-error'
import { forgetInvite, keepInvite, keptInvite, takeInviteFromAddress } from '../utils/kept-invite'
import { onPageOpen } from '../../core/utils/page-open'
import { diagnostics } from '../../core/utils/diagnostics'
import { awaitable, useLiveQuery } from '../../core/utils/live-query'
import { useAdminQuery } from '../../core/utils/admin-query'
import { combineState } from '../../core/utils/state'
import { useApiNamespace, useBackendNamespace } from '../../core/utils/namespace'
import { usePageOrigin } from '../../core/utils/page-origin'
import { usePagePath } from '../../core/composables/use-page-path'

export type { AccessConsole, AccessPhaseState, AdmitResult, MemberTicket } from '../../../convex/access/index'
export type { AccessPhase, InviteKind, InviteStatus } from '../../../convex/access/tickets'

/** The functions re-exported from your `backend/access.ts`. */
export interface AccessApiRefs {
  getAccessPhase?: FunctionReference<'query', 'public', Record<string, never>, AccessPhaseState>
  checkInvite?: FunctionReference<'mutation', 'public', { code: string }, { status: InviteStatus }>
  getAccessConsole?: FunctionReference<'query', 'public', Record<string, never>, AccessConsole | null>
  setAccessPhase?: FunctionReference<'mutation', 'public', { phase: AccessPhase }, null>
  createInvite?: FunctionReference<'mutation', 'public', { kind: InviteKind, label: string, maxUses: number, expiresAt?: number }, { id: string, code: string }>
  revokeInvite?: FunctionReference<'mutation', 'public', { id: string }, null>
  admitEmails?: FunctionReference<'mutation', 'public', { emails: string[], label?: string, email?: boolean }, AdmitResult>
  getMemberTicket?: FunctionReference<'query', 'public', Record<string, never>, MemberTicket | null>
  issueMemberTicket?: FunctionReference<'mutation', 'public', Record<string, never>, MemberTicket>
}

export interface UseAccessPhaseOptions {
  /** Override the injected `api.access` namespace. */
  api?: AccessApiRefs
}

export interface UseAccessPhaseReturn {
  /** The app's launch phase, live: `'early-access'`, `'invite-only'` or `'public'`. `'public'` for an app without `backend/access.ts`. */
  phase: ComputedRef<AccessPhase | undefined>
  /** `true` once the app is public: anyone signs up. */
  isPublic: ComputedRef<boolean>
  /** `true` until the phase is first read. */
  isLoading: ComputedRef<boolean>
  /** `true` once the phase is known: read, or `'public'` in an app without `backend/access.ts`. */
  isReady: ComputedRef<boolean>
  /** Why the phase could not be read, else `null`. The read never throws. */
  error: ComputedRef<BackendError | null>
}

/**
 * The app's launch phase, so a page offers what a visitor can do now: join
 * the waitlist in early access, bring an invite code while invite only,
 * sign up once public. Rendered on the server, so the page never flashes
 * the open version before the closed one, and live after.
 *
 * @example
 * ```vue
 * <script setup lang="ts">
 * const { phase } = useAccessPhase()
 * </script>
 * <template>
 *   <NuxtLink v-if="phase === 'invite-only'" to="/login">I have an invite</NuxtLink>
 * </template>
 * ```
 */
export function useAccessPhase(options: UseAccessPhaseOptions = {}): UseAccessPhaseReturn & PromiseLike<UseAccessPhaseReturn> {
  // Optional: an app without `backend/access.ts` is public, with no warning.
  const api = options.api ?? useApiNamespace<AccessApiRefs>('access') ?? {}
  if (!api.getAccessPhase) {
    // Known without a read: ready at once.
    return awaitable({ phase: computed(() => 'public' as const), isPublic: computed(() => true), isLoading: computed(() => false), isReady: computed(() => true), error: computed(() => null) }, Promise.resolve())
  }
  const read = useLiveQuery(api.getAccessPhase, {}, { server: true })
  const phase = computed(() => read.data.value?.phase)
  return awaitable({
    phase,
    isPublic: computed(() => phase.value === 'public'),
    isLoading: read.isLoading,
    isReady: read.isReady,
    error: read.error,
  }, read)
}

export interface UseInviteOptions {
  /** Override the injected `api.access` namespace. */
  api?: AccessApiRefs
  /**
   * Open the access link the page was reached by (default `false`), for the
   * page an access link opens: `/invite`, or an app's own page there. Once
   * the page mounts, the token leaves the address's fragment (`#<token>`)
   * at once and the tab keeps it, so a reload while the session settles
   * still has it. Once the session settles, a signed-in visitor's is
   * forgotten, as there is no sign-up to hand it to, and anyone else's, or
   * the one the tab kept, is checked. `linkChecked` says when that is done.
   */
  fromAddress?: boolean
}

export interface UseInviteReturn {
  /**
   * Check an invite code or an access link's token, and keep it for this
   * tab while it is valid, so the next sign-in carries it. With no
   * argument, it reads an access link's token from the address's fragment
   * (`/invite#<token>`) and strips it from the address, or checks the one
   * this tab keeps. Never rejects: a failed check is in `error`, and keeps
   * the code for the next try; only an answer that it admits nobody drops it.
   */
  check: (codeOrToken?: string) => Promise<InviteStatus | null>
  /** How the last check came out: `valid`, `expired`, `used-up`, `revoked` or `unknown`; `null` before one. */
  status: Ref<InviteStatus | null>
  /** `true` while a check runs. */
  isPending: ComputedRef<boolean>
  /** Why the last check failed (a rate limit, say), else `null`. */
  error: ComputedRef<BackendError | null>
  /** Whether this tab keeps a valid code or token for its next sign-in. */
  isKept: ComputedRef<boolean>
  /** Drop the kept code or token. */
  forget: () => void
  /**
   * `true` once the access link has been opened: with `fromAddress`, once
   * the page mounted and the session settled (the server cannot read the
   * fragment); from the start without it.
   */
  linkChecked: Readonly<Ref<boolean>>
  /** Whether a ticket was asked about at all: a link brought one, the tab kept one, or a code was checked. */
  asked: Readonly<Ref<boolean>>
  /**
   * The referral code the address carries, `/invite?ref=<code>`: the
   * referral page links here with it for a visitor who holds an invite
   * while the app is closed. `null` without one, or with no referral page
   * to go back to. It claims nothing by itself.
   */
  referral: ComputedRef<string | null>
  /**
   * Where the way on to sign in goes: the sign-in page, which hands the kept
   * code over; with a `referral`, returning to that referral page, where
   * the person claims it with its button once signed in. A member's ticket
   * of `memberTickets({ referrals })` has claimed the friend for its
   * member by then, whatever the address says. `null` with the sign-in
   * page turned off.
   */
  signInTo: ComputedRef<string | null>
}

/**
 * Redeem an invite code or an access link on a page of your own: check it
 * before anyone signs in, and keep it for the tab so the sign-in hands it
 * over with the code. The account's creation checks it again and counts
 * the use. The packaged `/invite` page is built on it.
 *
 * @example
 * ```vue
 * <script setup lang="ts">
 * const { check, status } = useInvite()
 * const code = ref('')
 * </script>
 * <template>
 *   <form @submit.prevent="check(code)"><input v-model="code"></form>
 *   <NuxtLink v-if="status === 'valid'" to="/login">Continue to sign in</NuxtLink>
 * </template>
 * ```
 */
export function useInvite(options: UseInviteOptions = {}): UseInviteReturn {
  const api = useBackendNamespace<AccessApiRefs>('access', 'useInvite', options.api)
  const route = useRoute()
  const loginPath = usePagePath('login')
  const landing = usePagePath('referral')
  // A referral is only carried back to a page that can claim it: the referral page, over the app's claim.
  const claims = Boolean(landing.value && useApiNamespace<{ claimReferral?: unknown }>('referrals')?.claimReferral)
  const runCheck = api.checkInvite ? useMutation(api.checkInvite) : null
  const actions = useActions()
  const { isPending, run } = actions
  const failure = actions.error
  const status = ref<InviteStatus | null>(null)
  const kept = ref(keptInvite() !== null)
  const linkChecked = ref(!options.fromAddress)
  const asked = ref(false)
  const referral = computed(() => {
    const value = route.query.ref
    const code = Array.isArray(value) ? value[0] : value
    return claims && typeof code === 'string' ? normalizeShareCode(code) : null
  })

  const check: UseInviteReturn['check'] = async (codeOrToken) => {
    // A link's token leaves the address at once, so it is kept first: a check
    // that fails (a limit, the network) loses nothing, and a reload checks
    // the kept one again.
    const code = (codeOrToken ?? takeInviteFromAddress() ?? keptInvite() ?? '').trim()
    if (!code) {
      status.value = 'unknown'
      return status.value
    }
    asked.value = true
    keepInvite(code)
    kept.value = true
    try {
      return await run(async () => {
        if (!runCheck) throw new Error('[nuxt-backend] Checking an invite needs `checkInvite` re-exported from setupAccess() in backend/access.ts, or pass `{ api }` to useInvite().')
        const answer = await runCheck({ code })
        status.value = answer.status
        // Only a definite answer drops it.
        if (answer.status !== 'valid') forgetInvite()
        kept.value = answer.status === 'valid'
        return answer.status
      })
    }
    catch {
      return null
    }
  }

  const forget = () => {
    forgetInvite()
    kept.value = false
  }

  if (options.fromAddress) {
    const auth = inject(ConvexAuthStateKey, null)
    const open = () => {
      // The link's token leaves the address at once, kept for the tab, so a reload while the session settles still has it.
      const taken = takeInviteFromAddress()
      if (taken) {
        keepInvite(taken)
        kept.value = true
      }
      // The session settles first: a signed-in visitor's link is neither checked nor kept. Once is enough.
      let started = false
      const stop = watch(() => auth != null && auth.isLoading.value, async (loading) => {
        if (loading || started) return
        started = true
        queueMicrotask(() => stop())
        if (auth?.isAuthenticated.value) forget()
        else if (kept.value) await check()
        linkChecked.value = true
      }, { immediate: true })
    }
    onPageOpen(open)
  }

  return {
    check,
    status,
    isPending,
    error: computed(() => failure.value),
    isKept: computed(() => kept.value),
    forget,
    linkChecked,
    asked,
    referral,
    signInTo: computed(() => {
      if (!loginPath.value) return null
      if (!referral.value || !landing.value) return loginPath.value
      // Back to the page, never its claim: the address alone claims nothing, the person does, with the page's button.
      const back = landing.value.replace(':code', encodeURIComponent(referral.value))
      return `${loginPath.value}?redirect=${encodeURIComponent(back)}`
    }),
  }
}

export interface UseAdminAccessOptions {
  /** Override the injected `api.access` namespace. */
  api?: AccessApiRefs
}

export interface UseAdminAccessReturn {
  /** The Access tab's data, live: the phase, the codes and links, the member tickets, the invitations by address. `null` for a caller who is no administrator, `undefined` while it is read. */
  console: ComputedRef<AccessConsole | null | undefined>
  /** `true` while it is first read. */
  isLoading: ComputedRef<boolean>
  /** `true` once the first read has landed without an error, telling "nothing yet" from "nothing". */
  isReady: ComputedRef<boolean>
  /** `true` while a change is saved. */
  isPending: ComputedRef<boolean>
  /** Why the last change failed, else why the read failed (`forbidden` for a caller who is no administrator), else `null`. */
  error: ComputedRef<BackendError | null>
  /** Move the app to a phase. Takes a recent sign-in. Rejects on failure. */
  setPhase: (phase: AccessPhase) => Promise<void>
  /** Make a code or a link and answer it, once. Takes a recent sign-in. Rejects on failure. */
  createInvite: (input: { kind: InviteKind, label: string, maxUses: number, expiresAt?: number }) => Promise<{ id: string, code: string }>
  /** Close a code, a link or a member's ticket, or delete an unused invitation by address. Takes a recent sign-in. Rejects on failure. */
  revoke: (id: string) => Promise<void>
  /** Invite addresses: with no email, unless `email` asks for one ("Email them", about a hundred an hour). Takes a recent sign-in. Rejects on failure. */
  admit: (emails: string[], label?: string, options?: { email?: boolean }) => Promise<AdmitResult>
}

/**
 * The admin console's Access tab, as data: the launch phase and its
 * change, the invite codes and access links, the member tickets, and
 * the invitations by address, through `backend/access.ts`. Every change is an
 * administrator's in person and takes a recent sign-in
 * (`useReauthentication().withReauthentication` asks for one). A caller
 * who is no administrator reads `null` and `forbidden` in `error`.
 */
export function useAdminAccess(options: UseAdminAccessOptions = {}): UseAdminAccessReturn {
  const api = useBackendNamespace<AccessApiRefs>('access', 'useAdminAccess', options.api)
  const auth = inject(ConvexAuthStateKey, null)
  const signedOut = computed(() => auth == null || !auth.isAuthenticated.value)
  const authLoading = computed(() => auth != null && auth.isLoading.value)
  const read = useAdminQuery(api.getAccessConsole, () => (signedOut.value ? 'skip' : {}))
  const actions = useActions({ signedOut: () => signedOut.value })
  const { isPending, run } = actions
  const call = <A extends DefaultFunctionArgs, R>(ref: FunctionReference<'mutation', 'public', A, R> | undefined, name: string) => {
    if (!ref && diagnostics.enabled) console.warn(`[nuxt-backend] useAdminAccess(): the backend exports no \`${name}\`: re-export it from backend/access.ts with the rest of \`access.api\`.`)
    const mutate = ref ? useMutation(ref) : null
    return (args: A) => run(async () => {
      if (!mutate) throw new Error(`[nuxt-backend] The Access tab needs \`${name}\` re-exported from setupAccess() in backend/access.ts, or pass \`{ api }\` to useAdminAccess().`)
      return await mutate(args as never) as R
    })
  }
  const setPhase = call(api.setAccessPhase, 'setAccessPhase')
  const createInvite = call(api.createInvite, 'createInvite')
  const revoke = call(api.revokeInvite, 'revokeInvite')
  const admit = call(api.admitEmails, 'admitEmails')

  const combined = combineState({ reads: [read], session: { isLoading: authLoading }, actions: actions, refusalFirst: true })
  return {
    console: computed(() => {
      if (authLoading.value) return undefined
      if (signedOut.value || read.error.value?.code === 'forbidden') return null
      return read.data.value
    }),
    isLoading: combined.isLoading,
    isReady: combined.isReady,
    isPending,
    error: combined.error,
    setPhase: async (phase) => {
      await setPhase({ phase })
    },
    createInvite: input => createInvite(input),
    revoke: async (id) => {
      await revoke({ id })
    },
    admit: (emails, label, options = {}) => admit({ emails, ...(label?.trim() ? { label } : {}), ...(options.email ? { email: true } : {}) }),
  }
}

export interface UseMemberTicketOptions {
  /** Override the injected `api.access` namespace. */
  api?: AccessApiRefs
}

export interface UseMemberTicketReturn {
  /**
   * The signed-in member's ticket, live: `open` once the app is public,
   * `off` while the program is, `none` until they ask for one, then
   * `issued` with its token, its uses, the ones left and its end. `null`
   * signed out, `undefined` while it is read.
   */
  ticket: ComputedRef<MemberTicket | null | undefined>
  /**
   * The link to share once issued, `<origin>/invite#<token>` on the page's
   * own origin (on the server, the request's own host, never a forwarded
   * one) and the `invite` page's path, else `null`.
   */
  link: ComputedRef<string | null>
  /** Mint the member's ticket, or answer the one they hold. Rejects on failure, which `error` holds too. */
  issue: () => Promise<MemberTicket>
  /** `true` while the ticket is first read. */
  isLoading: ComputedRef<boolean>
  /** `true` once the first read has landed without an error, telling "nothing yet" from "nothing". */
  isReady: ComputedRef<boolean>
  /** `true` while `issue` runs. */
  isPending: ComputedRef<boolean>
  /** Why the last `issue` failed, else why the read failed, else `null`. */
  error: ComputedRef<BackendError | null>
}

/**
 * A member's ticket (`access.memberTickets`), on markup of your own: the
 * access link a member shares while the app is closed, admitting a few
 * friends past the waitlist. `issue` mints it the first time and answers
 * the same one after, until it expires. The token rides in the link's
 * fragment, out of every server's logs, and the packaged `/invite` page
 * redeems it. With `memberTickets({ referrals })`, each friend it admits
 * counts as the member's referral from the moment their account is made.
 *
 * @example
 * ```vue
 * <script setup lang="ts">
 * const { ticket, link, issue } = useMemberTicket()
 * </script>
 * <template>
 *   <button v-if="ticket?.state === 'none'" @click="issue()">Get my ticket</button>
 *   <p v-else-if="ticket?.state === 'issued'">{{ ticket.left }} of {{ ticket.uses }} left: {{ link }}</p>
 * </template>
 * ```
 */
export function useMemberTicket(options: UseMemberTicketOptions = {}): UseMemberTicketReturn {
  const api = useBackendNamespace<AccessApiRefs>('access', 'useMemberTicket', options.api)
  const auth = inject(ConvexAuthStateKey, null)
  const signedOut = computed(() => auth == null || !auth.isAuthenticated.value)
  const authLoading = computed(() => auth != null && auth.isLoading.value)
  if (!api.getMemberTicket && diagnostics.enabled) console.warn('[nuxt-backend] useMemberTicket(): the backend exports no `getMemberTicket`: re-export `access.memberTickets(…).api` from backend/access.ts.')
  const read = useLiveQuery(api.getMemberTicket, () => (signedOut.value ? 'skip' : {}))
  const runIssue = api.issueMemberTicket ? useMutation(api.issueMemberTicket) : null
  const actions = useActions({ signedOut: () => signedOut.value })
  const { isPending, run } = actions
  // What `issue` answered, until the live read catches up with it.
  const issued = ref<MemberTicket | null>(null)
  const invitePath = usePagePath('invite')
  const origin = usePageOrigin()
  const ticket = computed<MemberTicket | null | undefined>(() => {
    if (authLoading.value) return undefined
    if (signedOut.value) return null
    return read.data.value?.state === 'issued' || !issued.value ? read.data.value : issued.value
  })
  const combined = combineState({ reads: [read], session: { isLoading: authLoading }, actions: actions })
  return {
    ticket,
    link: computed(() => {
      const current = ticket.value
      if (current?.state !== 'issued' || !invitePath.value) return null
      return `${origin}${invitePath.value}#${current.token}`
    }),
    issue: () => run(async () => {
      if (!runIssue) throw new Error('[nuxt-backend] A member ticket needs `issueMemberTicket` re-exported from access.memberTickets(…).api in backend/access.ts, or pass `{ api }` to useMemberTicket().')
      const answer = await runIssue({})
      issued.value = answer
      return answer
    }),
    isLoading: combined.isLoading,
    isReady: combined.isReady,
    isPending,
    error: combined.error,
  }
}
