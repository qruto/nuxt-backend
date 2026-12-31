import { RateLimiter } from '@convex-dev/rate-limiter'
import type { FunctionReference, GenericActionCtx, GenericDataModel } from 'convex/server'
import { v } from 'convex/values'
import type { Resend } from 'resend'
import { clip } from '../../core/text.js'
import { backendEnvironment, contactMailbox, readEnv } from '../../core/delivery.js'
import { isLive } from '../../core/environment.js'
import { backendError } from '../../core/errors.js'
import {
  authenticSender,
  checkedReply,
  contactProblem,
  contactRefOf,
  defined,
  CONTACT_MESSAGE_MAX,
  type InboundRejection,
  INBOUND_ATTACHMENTS_MAX, INBOUND_RECIPIENTS_MAX,
  INBOUND_TEXT_MAX,
  type ContactInput,
  type InboundAuthentication,
  type InboundRoute,
  namesOneMailbox,
  parseAddress,
  type ParsedAddress,
  replyAddressFor,
  replyRecipients,
  routeOf,
} from './rules.js'
import { logBackend } from '../../core/log.js'
import { protectionEnv } from '../../core/proof.js'
import { normalizeEmail, sha256Hex } from '../../core/tokens.js'
import { addressDigest } from '../../access/waitlist/rules.js'
import { type AdapterFindOne, refuseCaller } from '../../core/policy.js'
import { callerId, type PackagedBuilders } from '../../core/packaged.js'
import { vInboundSyncReport, vInboxConsole } from './validators.js'
import { verifyHuman } from '../../core/functions.js'
import { DEFAULT_LIMITS } from '../../core/rate-limit.js'
import { emailProvider } from '../provider.js'
import { findWebhook, webhookUrl } from '../sync.js'

// The contact form and inbound mail, behind the email domain: the form's write
// and its protections, the receiving webhook's routing (reply addresses,
// workspace addresses, the support inbox), the Inbox tab's two functions and
// the sync that prepares the provider. The rows live in the `backend`
// component (`components/backend/inbound.ts`); the rules both sides share are
// in `../inbound-rules.ts`.

/** A message as the hooks receive it, once it is verified and stored. */
export interface InboundMessage {
  /** The email provider's id for the received email: read an attachment's content with it. */
  id: string
  /** The sender's address. */
  from: string
  /** The sender's display name, when the mail gave one. */
  name?: string
  /** The address it came to. */
  to: string
  subject: string
  text: string | null
  /** The HTML part. An image inside the mail stays the `cid:` reference it came as: its bytes are an attachment's. */
  html: string | null
  /** Each attachment's name and size; its content is one more call to the provider. */
  attachments: Array<{ name: string, size: number | null }>
  /** When the mail arrived, as epoch ms. */
  receivedAt: number
  /**
   * What the provider's checks of the sender answered; `null` when it gave
   * no results. A reply passed DMARC before it got here. Workspace mail only
   * did not fail it: unless `dmarc` is `'pass'`, `from` is a claim, not a
   * proof of who wrote.
   */
  authentication: InboundAuthentication | null
}

/** A minimal action context (just the `run*` callers), so any app action or HTTP action ctx fits. */
type HookCtx = Pick<GenericActionCtx<GenericDataModel>, 'runQuery' | 'runMutation' | 'runAction'>

/** What `defineBackend({ email: { inbound } })` takes. */
export interface InboundOptions {
  /**
   * The receiving domain: a subdomain whose MX records point at the email
   * provider (`in.panels.app`). Reply addresses and workspace addresses live
   * on it. On a dev deployment, the `<id>.resend.app` address the provider
   * gives every account.
   */
  domain?: string
  /**
   * The support address (`support@panels.app`): an inbox at the email
   * provider that stores and threads the conversation. The contact form posts
   * its messages into it, and `npx nuxt-backend email sync` creates it.
   */
  support?: string
  /**
   * Called when a person replies by email to a reply address
   * (`email.replyAddress`), once the sender passed DMARC and is that person's
   * own address. The reply is in `message`; `thread` is what the address named.
   *
   * @guarantee
   * - Runs: in the webhook's HTTP action, after the message is verified and stored
   * - Delivery: at least once: a message already handled answers 200 without running it again, but one whose hook threw is redelivered
   * - Order: as the provider delivers: no order across messages
   * - When it throws: logged as `handler_error`, answered 500, and the provider delivers the message again, which spends no limit twice; the stored copy is not duplicated, and the message's other recipients get their turn
   * - Idempotency: key what it writes on `message.id`
   */
  onReply?: (ctx: HookCtx, event: { userId: string, thread: string, message: InboundMessage }) => Promise<void>
  /**
   * Called when mail arrives at a workspace's own address on the receiving
   * domain (its slug), unless the sender failed the DMARC check. That
   * proves no sender: many domains publish no rules to check. Trust
   * `message.from` only when `message.authentication?.dmarc` is `'pass'`.
   *
   * @guarantee
   * - Runs: in the webhook's HTTP action, after the message is verified and stored
   * - Delivery: at least once: a message already handled answers 200 without running it again, but one whose hook threw is redelivered
   * - Order: as the provider delivers: no order across messages
   * - When it throws: logged as `handler_error`, answered 500, and the provider delivers the message again, which spends no limit twice; the stored copy is not duplicated, and the message's other recipients get their turn
   * - Idempotency: key what it writes on `message.id`
   */
  onWorkspaceMail?: (ctx: HookCtx, event: { workspaceId: string, slug: string, message: InboundMessage }) => Promise<void>
}

/** What `defineBackend({ email: { contact } })` takes. */
export interface ContactOptions {
  /**
   * The team's mailbox: a contact message is copied there with the sender's
   * address as its reply-to, when there is no support inbox. On a
   * `development` deployment the copy goes to the provider's sandbox inbox
   * (`delivered@resend.dev`) instead, which the dev inbox reads. A test
   * address here gets no copy on a sandbox or a preview that publishes its
   * dev inbox, where anyone could read it: give it a real address.
   */
  to?: string
}

/** One row of the Inbox tab. */
export interface InboxRow {
  id: string
  /** `contact` (the form), `reply` (a reply address), `workspace` (a workspace's address) or `support` (the support inbox). */
  kind: 'contact' | 'reply' | 'workspace' | 'support'
  /** When it was sent or arrived, as epoch ms. */
  at: number
  /** The sender's address. */
  from: string | null
  name: string | null
  /** Whether the sender's address is proven: a mail that passed DMARC. `false` for any other mail, whose sender may be forged, and for mail stored before 0.8; `null` for the contact form, where an address is only typed. */
  verified: boolean | null
  /** The account that sent it, when it was one. */
  account: { id: string, name: string, email: string } | null
  subject: string | null
  text: string
  attachments: Array<{ name: string, size?: number }>
  /** A contact message: where its copy went (`support`, `copy`, `kept`, `held` or `failed`). */
  delivery: 'support' | 'copy' | 'kept' | 'held' | 'failed' | null
  workspaceId: string | null
  thread: string | null
  /** Whether an administrator can answer it here: it sits in the support inbox. */
  canReply: boolean
  /** Where a reply goes: the addresses the message asks to be answered at, which may differ from `from`. `null` when it was not stored (a message from before 0.8, a contact message without an address). */
  replyTo: string[] | null
  repliedAt: number | null
}

/** Everything the Inbox tab shows. */
export interface AdminInbox {
  /** The support address; `null` without a support inbox. */
  support: string | null
  /** Newest first, at most 100. */
  rows: InboxRow[]
}

/** What `syncInbound` reports to `nuxt-backend email sync`, and to `doctor --fix`, which plans it with a dry run (`{ dryRun: true }`). */
export interface InboundSyncReport {
  /** The support address, or `null` when the email domain names none. */
  support: string | null
  /** The inbox: found, made now (`would-create` on a dry run), or `null` without a support address or a domain to make it on. */
  inbox: 'found' | 'created' | 'would-create' | null
  /** The receiving domain's state at the provider, or `null` when the address names a domain the account does not hold. */
  domain: { name: string, status: string, receiving: boolean } | null
  /** This deployment's webhook, which carries the events: found, its events completed (`would-update` on a dry run, with the events it would add), or missing (it needs the route's URL and secret, which only you can set). */
  webhook: { state: 'ok' | 'updated' | 'would-update' | 'missing', id: string | null, added: string[] }
  /** What is left to do by hand, in words. */
  todo: string[]
}

interface InboundRefs {
  inbound: {
    replyToken: FunctionReference<'mutation', 'internal', { userId: string, thread: string }, string>
    replyOf: FunctionReference<'query', 'internal', { token: string }, { userId: string, thread: string } | null>
    storeContact: FunctionReference<'mutation', 'internal', { userId?: string, name?: string, email?: string, message: string, locale?: string, support?: string, to?: string }, { id: string, ref: string, delivery: 'support' | 'copy' | 'kept' | 'held' | 'failed' }>
    linkContact: FunctionReference<'mutation', 'internal', { ref: string, threadId: string, inboxEmailId: string }, boolean>
    storedInbound: FunctionReference<'query', 'internal', { emailId: string }, Array<{ to: string, handled: boolean }>>
    recordInbound: FunctionReference<'mutation', 'internal', { message: StoredInbound }, { id: string, fresh: boolean, handled: boolean }>
    markHandled: FunctionReference<'mutation', 'internal', { id: string }, null>
    markReplied: FunctionReference<'mutation', 'internal', { kind: 'contact' | 'inbound', id: string, by: string }, null>
    replyTarget: FunctionReference<'query', 'internal', { kind: 'contact' | 'inbound', id: string }, { kind: 'contact' | 'support', threadId: string, inboxEmailId: string } | null>
    consoleRows: FunctionReference<'query', 'internal', Record<string, never>, Array<Omit<InboxRow, 'account'> & { userId: string | null, threadId: string | null }>>
  }
  slugs: { resolve: FunctionReference<'query', 'internal', { slug: string }, { workspaceId: string, slug: string } | null> }
  adapter: { findOne: AdapterFindOne }
}

/** A recipient on the receiving domain that something claims: a reply address (with its owner and thread) or a workspace's slug. */
type Accepted
  = { recipient: string, /** Stored by an earlier delivery of the event whose hook did not finish: the limits are spent already. */ stored: boolean }
    & ({ kind: 'reply', userId: string, thread: string } | { kind: 'workspace', workspaceId: string, slug: string })

/** What a recipient's own limit counts under: the workspace, or the person and the thread of a reply address, so two spellings of one address share it. */
const recipientKey = (target: { kind: 'reply', userId: string, thread: string } | { kind: 'workspace', workspaceId: string }): string =>
  target.kind === 'reply' ? `reply:${target.userId}:${target.thread}` : `workspace:${target.workspaceId}`

/** The events the webhook at the provider must carry for inbound mail. */
const INBOUND_EVENTS = ['email.received', 'inbox.email.received'] as const

interface StoredInbound {
  emailId: string
  route: 'reply' | 'workspace' | 'support'
  to: string
  from: string
  fromName?: string
  dmarc?: string
  replyTo: string[]
  subject: string
  text?: string
  attachments: Array<{ name: string, size?: number }>
  receivedAt: number
  userId?: string
  thread?: string
  workspaceId?: string
  threadId?: string
  inboxEmailId?: string
}

/** Inline images stay references: written into the HTML, those of one large mail would not fit in an HTTP action's memory. */
const READ_OPTIONS = { html_format: 'cid' } as const

/** A received email as the provider returns it: what the file reads of it. `authentication` is in its API and not in the SDK's type. */
type ReceivedMail = { authentication?: InboundAuthentication | null, text?: string | null, html?: string | null, subject?: string | null, reply_to?: string[] | null, created_at: string, headers?: Record<string, string> | null, attachments?: Array<{ id?: string, filename?: string | null, size?: number | null }> }

/** The webhook event data this file reads (`email.received`, `inbox.email.received`). */
interface ReceivedData {
  email_id?: string
  from?: string
  to?: string[]
  cc?: string[]
  received_for?: string[]
  subject?: string
  created_at?: string
  inbox_id?: string
  thread_id?: string
  thread?: { subject?: string | null }
  email?: {
    id?: string
    direction?: string
    from?: string
    to?: string[]
    cc?: string[]
    bcc?: string[]
    reply_to?: string[]
    subject?: string | null
    attachments?: Array<{ id?: string, filename?: string | null, size?: number | null }>
    received_at?: string
  }
  attachments?: Array<{ id?: string, filename?: string | null, size?: number | null }>
}

/** An `inbox.email.received` event with the parts a stored message needs. */
type SupportEvent = ReceivedData & { thread_id: string, email: NonNullable<ReceivedData['email']> & { id: string } }

/** The rate limits the contact form, inbound mail and the Inbox tab's replies spend, as `backend.limits` holds them. */
export interface InboundRateLimiter {
  limit: (ctx: never, name: 'contact' | 'contactGlobal' | 'inboundMail' | 'inboundMailRecipient' | 'inboundMailGlobal' | 'admin', options?: { key?: string, count?: number, throws?: boolean }) => Promise<{ ok: boolean, retryAfter?: number }>
  /** What `limit` would answer, with nothing spent. */
  check: (ctx: never, name: 'inboundMail', options?: { key?: string }) => Promise<{ ok: boolean, retryAfter?: number }>
}

export interface InboundDeps {
  components: { backend: Record<string, unknown>, rateLimiter?: unknown }
  inbound: InboundOptions | undefined
  contact: ContactOptions | undefined
  /** The package's function builders, over the email domain's administrators. */
  fn: PackagedBuilders
  rateLimiter?: InboundRateLimiter
}

/** The provider's client; refused when the deployment has no key. */
async function providerClient(): Promise<Resend> {
  const key = readEnv('EMAIL_API_KEY')
  if (!key) throw backendError('unavailable', { service: 'email', reason: 'provider_refused' }, '[nuxt-backend] Inbound mail needs EMAIL_API_KEY on the deployment.')
  return await emailProvider(key)
}

/** An error the provider answered with, as its status. */
const isNotFound = (error: { name?: string, statusCode?: number | null } | null | undefined): boolean => error?.name === 'not_found' || error?.statusCode === 404

/** The provider refused a call: thrown in the webhook, it answers 500 and the provider delivers the event again. */
const refused = (error: { message: string } | null | undefined): Error => backendError('unavailable', { service: 'email', reason: 'provider_refused' }, `[nuxt-backend] Resend: ${error?.message ?? 'no message'}`)

/** The inbox ids of support addresses, for the isolate's life: an address keeps its id. */
const inboxIds = new Map<string, string>()

/** Whether a received email's sender is authentic enough ({@link authenticSender}): a `From` that lists several mailboxes never is. */
function authentic(mail: ReceivedMail, options: { strict: boolean }): boolean {
  return namesOneMailbox(mail.headers?.from ?? '') && authenticSender(mail.authentication, options)
}

/** Each attachment as the hooks and the console see it. */
function attachmentsOf(list: ReceivedData['attachments']): Array<{ name: string, size?: number }> {
  return (list ?? []).slice(0, INBOUND_ATTACHMENTS_MAX).map(item => ({
    name: clip(item.filename ?? 'attachment', 255),
    ...(typeof item.size === 'number' ? { size: item.size } : {}),
  }))
}

/** The address list of a webhook field, as parsed addresses. */
function addressesOf(...lists: Array<string[] | undefined>) {
  const seen = new Set<string>()
  const parsed = []
  for (const value of lists.flatMap(list => list ?? [])) {
    const address = parseAddress(value)
    if (!address || seen.has(address.address)) continue
    seen.add(address.address)
    parsed.push(address)
  }
  return parsed
}

/**
 * The contact form and inbound mail for the email domain. Everything is built
 * lazily from the options: an app without `inbound` or `contact` pays for
 * none of it.
 */
export function createInbound(deps: InboundDeps) {
  const { inbound, contact } = deps
  const refs = deps.components.backend as unknown as Partial<InboundRefs>
  const { fn } = deps
  const own = deps.components.rateLimiter
    ? new RateLimiter(deps.components.rateLimiter as never, { contact: DEFAULT_LIMITS.contact, contactGlobal: DEFAULT_LIMITS.contactGlobal, inboundMail: DEFAULT_LIMITS.inboundMail, inboundMailRecipient: DEFAULT_LIMITS.inboundMailRecipient, inboundMailGlobal: DEFAULT_LIMITS.inboundMailGlobal, admin: DEFAULT_LIMITS.admin })
    : undefined
  const limiter = (deps.rateLimiter ?? own) as InboundRateLimiter | undefined
  const domain = inbound?.domain?.trim().toLowerCase()
  const support = inbound?.support?.trim().toLowerCase()

  function component(): InboundRefs['inbound'] {
    if (!refs.inbound) throw new TypeError('[nuxt-backend] The contact form and inbound mail need the current backend component: run `npx nuxt-backend upgrade` and deploy.')
    return refs.inbound
  }

  const findUser = async (ctx: Pick<HookCtx, 'runQuery'>, field: '_id' | 'email', value: string) => refs.adapter
    ? await ctx.runQuery(refs.adapter.findOne, { model: 'user', where: [{ field, value }] }) as { _id?: string, name?: string | null, email?: string, locale?: string | null, banned?: boolean | null } | null
    : null

  // --- The reply address ---------------------------------------------------

  /**
   * An address on the receiving domain that carries a person and a thread,
   * for an email's `replyTo`: the same one every time for the same pair.
   */
  async function replyAddress(ctx: Pick<HookCtx, 'runMutation'>, options: { userId: string, thread: string }): Promise<string> {
    if (!domain) throw new TypeError('[nuxt-backend] email.replyAddress needs `defineBackend({ email: { inbound: { domain } } })`: the receiving domain the address lives on.')
    if (!options.userId || !options.thread) throw new TypeError('[nuxt-backend] email.replyAddress: name the person (`userId`) and the thread.')
    const token = await ctx.runMutation(component().replyToken, { userId: options.userId, thread: options.thread })
    return replyAddressFor(token, domain)
  }

  // --- The contact form ----------------------------------------------------

  /** Refuse a production deployment that checks no one: the form is closed there, never open. */
  function requireBotCheck(): void {
    const protection = protectionEnv()
    if (isLive(backendEnvironment()) && !protection.proofSecret && !protection.challengeSecretKey) {
      throw backendError('forbidden', { reason: 'bot_check' }, '[nuxt-backend] submitContactMessage: production has no bot check set up (PROTECTION_PROOF_SECRET or PROTECTION_CHALLENGE_SECRET_KEY), so the form is refused.')
    }
  }

  /**
   * The sender of a contact message: the signed-in account, else the name and
   * address typed. An administrator acting as an account is refused: a
   * message stored as the account's own would be words it never wrote.
   */
  async function senderOf(ctx: HookCtx & { auth: GenericActionCtx<GenericDataModel>['auth'] }) {
    const identity = await ctx.auth.getUserIdentity()
    if (identity) refuseCaller(identity as unknown as Record<string, unknown>, { impersonation: 'refused' }, 'submitContactMessage')
    const account = identity ? await findUser(ctx, '_id', identity.subject) : null
    return { accountId: account ? identity!.subject : null, account }
  }

  // Public: anyone may write, behind the bot check and the limits. An
  // administrator acting as an account is refused in the handler (senderOf).
  const submitContactMessage = fn.action('submitContactMessage', {
    policy: { access: 'public' },
    args: {
      name: v.optional(v.string()),
      email: v.optional(v.string()),
      message: v.string(),
      /** The honeypot: a field people never spot. A bot that fills it is told "sent", and nothing is written. */
      website: v.optional(v.string()),
      locale: v.optional(v.string()),
      human: v.optional(v.union(v.string(), v.null())),
    },
    returns: v.object({ sent: v.literal(true) }),
    handler: async (ctx, input): Promise<{ sent: true }> => {
      const { accountId, account } = await senderOf(ctx)
      const problem = contactProblem(defined({ name: input.name, email: input.email, message: input.message }) as ContactInput, { signedIn: accountId !== null })
      if (problem) throw backendError('invalid_input', { field: problem.field, reason: problem.reason }, `[nuxt-backend] submitContactMessage: ${problem.field} is ${problem.reason.replace('_', ' ')}.`)
      // A bot that fills the hidden field reads "sent": nothing is written, nothing is spent.
      if (input.website?.trim()) return { sent: true }
      const address = normalizeEmail(account ? account.email ?? '' : input.email!)
      requireBotCheck()
      await verifyHuman(ctx, input.human, { action: 'contact', subject: accountId ? undefined : address } as { action: string, subject?: string })
      if (limiter) {
        await limiter.limit(ctx as never, 'contact', { key: accountId ?? await addressDigest(address), throws: true })
        await limiter.limit(ctx as never, 'contactGlobal', { throws: true })
      }
      const name = (account ? account.name?.trim() : input.name?.trim()) || undefined
      const locale = (account?.locale || input.locale?.trim())?.slice(0, 35)
      // On a development deployment, the sandbox inbox; none where a public dev inbox would show it (contactMailbox).
      const to = contactMailbox(contact?.to)
      if (!support && contact?.to?.trim() && !to) logBackend('warn', 'email.contact_held', 'A contact message was stored and not sent to the team: its address is a test one, which this deployment\'s public dev inbox would show to anyone.')
      await ctx.runMutation(component().storeContact, defined({
        userId: accountId ?? undefined,
        name,
        email: address || undefined,
        message: input.message.trim().slice(0, CONTACT_MESSAGE_MAX),
        locale,
        support,
        to,
      }) as never)
      return { sent: true }
    },
  })

  // --- Receiving -----------------------------------------------------------

  /** A dropped message: one log line with the reason, never the sender, the subject or the text. */
  function reject(reason: InboundRejection): void {
    logBackend('warn', 'email.inbound_rejected', `Inbound mail was dropped (reason ${reason}).`)
  }

  /** What each recipient of one message was dropped for: a line for each reason, however many addresses it names. */
  function rejectAll(reasons: Array<InboundRejection | null>): void {
    for (const reason of new Set(reasons)) if (reason) reject(reason)
  }

  /**
   * Spend one address's own inbound limit; `false` past it. Spent before the
   * message is read at the provider, so a flood costs a bounded number of
   * reads and closes the flooded address alone. Mail to addresses nobody
   * holds spends nothing.
   */
  async function withinRecipient(ctx: HookCtx, key: string): Promise<boolean> {
    return !limiter || (await limiter.limit(ctx as never, 'inboundMailRecipient', { key })).ok
  }

  /**
   * Spend the sender's inbound limit and the deployment's, once the
   * provider's results are in; `false` for a message to drop. A sender that
   * passed DMARC spends its own bucket and any other a bucket apart, so mail
   * forged in a person's name never uses up theirs, nor the room each kind of
   * mail has on the deployment. A sender past its own limit spends none of
   * that room.
   */
  async function withinLimits(ctx: HookCtx, kind: StoredInbound['route'], sender: string, authentication: InboundAuthentication | null | undefined): Promise<boolean> {
    if (!limiter) return true
    const proven = authentication?.dmarc === 'pass'
    const own = (key: string) => ({ key: proven ? key : `unverified:${key}` })
    const bySender = own(await addressDigest(sender))
    if (!(await limiter.check(ctx as never, 'inboundMail', bySender)).ok) return false
    const shared = await limiter.limit(ctx as never, 'inboundMailGlobal', own(kind))
    if (!shared.ok) return proven ? putOff(ctx, shared.retryAfter) : false
    return (await limiter.limit(ctx as never, 'inboundMail', bySender)).ok
  }

  /**
   * Have the provider deliver a message later: the webhook answers its throw
   * with a 500. As many an hour as one address takes (the same limit, under a
   * key of its own), and `false` past that: the provider turns off a webhook
   * that keeps failing, and every other event with it.
   */
  async function putOff(ctx: HookCtx, retryAfter: number | undefined): Promise<false> {
    if (!await withinRecipient(ctx, 'put-off')) return false
    logBackend('warn', 'email.inbound_deferred', 'Inbound mail came past the deployment\'s limit (inboundMailGlobal); the email provider delivers it again later.')
    throw backendError('rate_limited', { limit: 'inboundMailGlobal', ...(retryAfter === undefined ? {} : { retryAfter }) })
  }

  /** Store a message once and run its hook unless the hook already finished with it. */
  async function deliver(ctx: HookCtx, stored: StoredInbound, hook: (() => Promise<void>) | undefined): Promise<void> {
    const { id, handled } = await ctx.runMutation(component().recordInbound, { message: stored })
    if (handled) return
    if (hook) await hook()
    await ctx.runMutation(component().markHandled, { id })
  }

  /** The provider's answer, or `null` when the message is already gone; any other refusal throws, so the provider delivers the event again. */
  function readOr<T>(answer: { data: T | null, error: { name?: string, statusCode?: number | null, message: string } | null }, what: string): T | null {
    if (answer.data) return answer.data
    if (isNotFound(answer.error)) {
      logBackend('warn', 'email.inbox_unread', `${what} could not be read from the email provider; it is gone.`)
      return null
    }
    throw refused(answer.error)
  }

  /** The recipients an earlier delivery of the same event stored, each with whether its hook finished. */
  async function storedFor(ctx: HookCtx, emailId: string): Promise<Map<string, boolean>> {
    return new Map((await ctx.runQuery(component().storedInbound, { emailId })).map(({ to, handled }) => [to, handled]))
  }

  /** What a reply address leads to: its token's owner, when the sender is that person and the account may still post; else why not. */
  async function acceptReply(ctx: HookCtx, token: string, sender: string) {
    const owner = await ctx.runQuery(component().replyOf, { token })
    if (!owner) return 'unknown_recipient' as const
    const person = await findUser(ctx, '_id', owner.userId)
    if (!person?.email || normalizeEmail(person.email) !== sender) return 'sender_mismatch' as const
    // A banned account is refused everywhere else: its old reply addresses carry no voice either.
    if (person.banned === true) return 'sender_mismatch' as const
    return { kind: 'reply' as const, userId: owner.userId, thread: owner.thread }
  }

  /** The workspace a slug leads to: the one that has it, or had it last. */
  async function acceptWorkspace(ctx: HookCtx, slug: string) {
    const workspace = refs.slugs ? await ctx.runQuery(refs.slugs.resolve, { slug }) : null
    return workspace ? { kind: 'workspace' as const, ...workspace } : 'unknown_recipient' as const
  }

  /** What a recipient's route leads to: a reply address's owner or a workspace; `null` for anything else. */
  async function accept(ctx: HookCtx, route: InboundRoute | null, sender: string) {
    if (route?.kind === 'reply') return acceptReply(ctx, route.token, sender)
    if (route?.kind === 'workspace') return acceptWorkspace(ctx, route.slug)
    return null
  }

  /** Whether the event's recipients on the receiving domain are claimed by nothing: reported once, unless the support inbox has them. */
  function unclaimed(routes: Array<{ route: InboundRoute | null }>, forSupport: boolean): boolean {
    if (routes.some(entry => entry.route && entry.route.kind !== 'support')) return false
    // The support inbox hands its own mail to its own event; anything else on the domain leads nowhere.
    if (!forSupport && routes.length) reject('unknown_recipient')
    return true
  }

  /**
   * What an `email.received` event asks for: the sender, and the recipients on
   * the receiving domain that a reply address or a workspace claims, checked
   * as far as the event allows (what costs nothing goes first), with each
   * one's own limit spent. A recipient an earlier delivery
   * finished with is left out, and one it stored spends no limit again. Each
   * costs reads of its own, so one message reaches at most
   * {@link INBOUND_RECIPIENTS_MAX}, the ones it was delivered for first.
   * `null` when there is nothing to do.
   */
  async function claim(ctx: HookCtx, emailId: string, data: ReceivedData): Promise<{ sender: ParsedAddress, accepted: Accepted[] } | null> {
    const named = addressesOf(data.received_for, data.to, data.cc)
    const routes = named.filter(recipient => recipient.domain === domain).slice(0, INBOUND_RECIPIENTS_MAX).map(recipient => ({ recipient: recipient.address, route: routeOf(recipient.address, defined({ domain: domain!, support }) as { domain: string, support?: string }) }))
    if (unclaimed(routes, named.some(recipient => recipient.address === support))) return null
    const sender = parseAddress(data.from)
    if (!sender) {
      reject('dmarc')
      return null
    }
    const known = await storedFor(ctx, emailId)
    const accepted: Accepted[] = []
    const dropped: Array<InboundRejection | null> = []
    for (const { recipient, route } of routes) {
      if (known.get(recipient)) continue
      const target = await accept(ctx, route, sender.address)
      const stored = known.has(recipient)
      if (target === null || typeof target === 'string') dropped.push(target)
      else if (stored || await withinRecipient(ctx, recipientKey(target))) accepted.push({ recipient, stored, ...target })
      else dropped.push('rate_limited')
    }
    rejectAll(dropped)
    return accepted.length ? { sender, accepted } : null
  }

  /** What the hooks receive and what is stored, for one recipient of a received email. */
  function received(emailId: string, sender: ParsedAddress, target: Accepted, mail: ReceivedMail): { message: InboundMessage, stored: StoredInbound } {
    const name = parseAddress(mail.headers?.from)?.name ?? sender.name
    const text = typeof mail.text === 'string' ? clip(mail.text, INBOUND_TEXT_MAX) : null
    const attachments = attachmentsOf(mail.attachments)
    const receivedAt = Date.parse(mail.created_at) || Date.now()
    const subject = mail.subject ?? ''
    return {
      message: { id: emailId, from: sender.address, ...defined({ name }), to: target.recipient, subject, text, html: typeof mail.html === 'string' ? mail.html : null, attachments: attachments.map(item => ({ name: item.name, size: item.size ?? null })), receivedAt, authentication: mail.authentication ?? null },
      stored: {
        emailId,
        route: target.kind,
        to: target.recipient,
        from: sender.address,
        ...defined({ fromName: name === undefined ? undefined : clip(name, 200), text: text ?? undefined, dmarc: mail.authentication?.dmarc ?? undefined }),
        replyTo: replyRecipients(mail.reply_to, sender.address),
        subject: clip(subject, 500),
        attachments,
        receivedAt,
        ...(target.kind === 'reply' ? { userId: target.userId, thread: target.thread } : { workspaceId: target.workspaceId }),
      },
    }
  }

  /** One recipient's part of a received email: its sender checked, the message stored and its hook run; or why it was dropped. */
  async function receiveFor(ctx: HookCtx, emailId: string, sender: ParsedAddress, target: Accepted, mail: ReceivedMail): Promise<InboundRejection | null> {
    if (!authentic(mail, { strict: target.kind === 'reply' })) return 'dmarc'
    if (!target.stored && !await withinLimits(ctx, target.kind, sender.address, mail.authentication)) return 'rate_limited'
    const { message, stored } = received(emailId, sender, target, mail)
    const hook = target.kind === 'reply'
      ? inbound?.onReply && (() => inbound.onReply!(ctx, { userId: target.userId, thread: target.thread, message }))
      : inbound?.onWorkspaceMail && (() => inbound.onWorkspaceMail!(ctx, { workspaceId: target.workspaceId, slug: target.slug, message }))
    await deliver(ctx, stored, hook || undefined)
    return null
  }

  /**
   * `email.received`: reply addresses and workspace addresses on the
   * receiving domain. One recipient's failure leaves the others their turn;
   * the first is thrown at the end, so the provider delivers the event again
   * for whoever is left.
   */
  async function receiveMail(ctx: HookCtx, data: ReceivedData): Promise<void> {
    const emailId = domain ? data.email_id : undefined
    const claimed = emailId ? await claim(ctx, emailId, data) : null
    if (!emailId || !claimed) return
    // Now the message itself, with the results of the provider's own checks.
    const mail = readOr(await (await providerClient()).emails.receiving.get(emailId, READ_OPTIONS), 'A received email')
    if (!mail) return
    const failures: unknown[] = []
    const dropped: Array<InboundRejection | null> = []
    for (const target of claimed.accepted) {
      try {
        dropped.push(await receiveFor(ctx, emailId, claimed.sender, target, mail))
      }
      catch (error) {
        failures.push(error)
      }
    }
    rejectAll(dropped)
    if (failures.length) throw failures[0]
  }

  /** The id of the support inbox, for an event that names the inbox by id and not by address; `null` when the provider holds no such inbox. Any other refusal throws, so the provider delivers the event again. */
  async function supportInboxId(client: Resend): Promise<string | null> {
    if (!support) return null
    const known = inboxIds.get(support)
    if (known) return known
    const { data, error } = await client.inboxes.get(support)
    if (data) inboxIds.set(support, data.id)
    else if (!isNotFound(error)) throw refused(error)
    return data?.id ?? null
  }

  /** Whether a support inbox event is for the inbox this app named: it was addressed to it, or the inbox's id is. */
  async function isOurs(client: Resend, data: ReceivedData): Promise<boolean> {
    const email = data.email
    if (addressesOf(email?.to, email?.cc, email?.bcc).some(item => item.address === support)) return true
    return Boolean(data.inbox_id) && await supportInboxId(client) === data.inbox_id
  }

  /**
   * The account of a support inbox email's sender, and whether it is
   * authentic: the provider's own results when it will tell. A forgery is
   * `rejected`, and only an authenticated sender is tied to its account.
   */
  async function senderAccount(ctx: HookCtx, client: Resend, emailId: string, sender: string): Promise<{ rejected: boolean, authentication?: InboundAuthentication, userId?: string }> {
    const received = await client.emails.receiving.get(emailId, READ_OPTIONS)
    if (!received.data && !isNotFound(received.error)) readOr(received, 'A support inbox email')
    const mail: ReceivedMail | null = received.data
    if (mail && !authentic(mail, { strict: false })) return { rejected: true }
    const authentication = mail?.authentication ?? undefined
    const person = authentication?.dmarc === 'pass' ? await findUser(ctx, 'email', sender) : null
    return { rejected: false, ...defined({ authentication, userId: person?._id }) }
  }

  /** A support inbox email as it is stored. */
  function supportMessage(data: SupportEvent, sender: ParsedAddress, body: { text: string | null, reply_to?: string[] | null }, checked: { authentication?: InboundAuthentication, userId?: string }): StoredInbound {
    const { email } = data
    return {
      emailId: email.id,
      route: 'support',
      to: support!,
      from: sender.address,
      ...defined({ fromName: sender.name === undefined ? undefined : clip(sender.name, 200), text: body.text ?? undefined, userId: checked.userId, dmarc: checked.authentication?.dmarc ?? undefined }),
      replyTo: replyRecipients(body.reply_to ?? email.reply_to, sender.address),
      subject: clip(data.thread?.subject ?? email.subject ?? '', 500),
      attachments: attachmentsOf(email.attachments),
      receivedAt: Date.parse(email.received_at ?? '') || Date.now(),
      threadId: data.thread_id,
      inboxEmailId: email.id,
    }
  }

  /** `inbox.email.received`: a message in the support inbox, or the thread a contact message became. */
  async function receiveInbox(ctx: HookCtx, data: ReceivedData): Promise<void> {
    const { email, thread_id: threadId } = data
    if (!support || !email?.id || !threadId || email.direction !== 'inbound') return
    const sender = parseAddress(email.from)
    if (!sender) return reject('dmarc')
    const client = await providerClient()
    if (!await isOurs(client, data)) return logBackend('info', 'email.inbox_other', 'Mail for another inbox of the email provider\'s account was left there: it is not the support inbox this deployment names.')
    const handled = (await storedFor(ctx, email.id)).get(support)
    if (handled) return
    // Every message spends the inbox's own limit before it costs a read at the provider, the copies this deployment sent included.
    // One an earlier delivery stored without finishing spent its limits then.
    if (handled === undefined && !await withinRecipient(ctx, 'support')) return reject('rate_limited')
    await receiveSupport(ctx, client, { ...data, thread_id: threadId, email: { ...email, id: email.id } }, { sender, stored: handled !== undefined })
  }

  /** A message of the support inbox, read at the provider: its sender checked, then tied to the contact message it is the copy of, or stored. */
  async function receiveSupport(ctx: HookCtx, client: Resend, data: SupportEvent, { sender, stored }: { sender: ParsedAddress, stored: boolean }): Promise<void> {
    const { email, thread_id: threadId } = data
    const body = readOr(await client.inboxes.threads.emails.get({ emailAddress: support!, threadId, emailId: email.id }), 'A support inbox email')
    if (!body) return
    const text = typeof body.text === 'string' ? clip(body.text, INBOUND_TEXT_MAX) : null
    const checked = await senderAccount(ctx, client, email.id, sender.address)
    if (checked.rejected) return reject('dmarc')
    // The copy of a contact message this deployment sent: its thread goes to its row in the Inbox tab, which the reference line at its foot finds. A row takes one thread, so a forged copy moves none.
    const ref = sender.address === parseAddress(readEnv('EMAIL_FROM'))?.address ? contactRefOf(text) : null
    if (ref && await ctx.runMutation(component().linkContact, { ref, threadId, inboxEmailId: email.id })) return
    if (!stored && !await withinLimits(ctx, 'support', sender.address, checked.authentication)) return reject('rate_limited')
    await deliver(ctx, supportMessage(data, sender, { ...body, text }, checked), undefined)
  }

  /**
   * Handle a verified `email.received` or `inbox.email.received` event: the
   * webhook route calls it before the app's own `'email:event'` hook. Mail the
   * options do not claim is acknowledged and ignored.
   */
  async function receive(ctx: HookCtx, event: { type: string, data: unknown }): Promise<void> {
    if (event.type === 'email.received') await receiveMail(ctx, (event.data ?? {}) as ReceivedData)
    else if (event.type === 'inbox.email.received') await receiveInbox(ctx, (event.data ?? {}) as ReceivedData)
  }

  // --- The Inbox tab -------------------------------------------------------

  const getAdminInbox = fn.query('getAdminInbox', {
    policy: { access: 'admin' },
    args: {},
    // Refused (`forbidden`) to anyone but an administrator now, in person.
    returns: vInboxConsole,
    handler: async (ctx): Promise<AdminInbox> => {
      const rows = await ctx.runQuery(component().consoleRows, {})
      const accounts = new Map<string, { id: string, name: string, email: string } | null>()
      for (const id of new Set(rows.map(row => row.userId).filter((id): id is string => id !== null))) {
        const person = await findUser(ctx, '_id', id)
        accounts.set(id, person?._id ? { id, name: person.name ?? '', email: person.email ?? '' } : null)
      }
      return {
        support: support ?? null,
        rows: rows.map(({ userId, threadId: _threadId, ...row }) => ({ ...row, account: userId ? accounts.get(userId) ?? null : null })),
      }
    },
  })

  const replyToInbox = fn.action('replyToInbox', {
    policy: { access: 'admin', recentSignIn: true },
    args: { kind: v.union(v.literal('contact'), v.literal('inbound')), id: v.string(), text: v.string() },
    returns: v.null(),
    handler: async (ctx, { kind, id, text }): Promise<null> => {
      const adminId = await callerId(ctx)
      const reply = checkedReply(text)
      if (!reply) throw backendError('invalid_input', { field: 'text' }, '[nuxt-backend] replyToInbox: write the reply (at most 10,000 characters).')
      const target = support ? await ctx.runQuery(component().replyTarget, { kind, id }) : null
      if (!support || !target) throw backendError('invalid_input', { field: 'id', reason: support ? 'no_thread' : 'no_inbox' }, '[nuxt-backend] replyToInbox: this message is not a thread of the support inbox.')
      // An administrator's write, under the per-caller limit the admin routes spend.
      if (limiter) await limiter.limit(ctx as never, 'admin', { key: adminId, throws: true })
      // The same reply to the same message goes out once, however often the call is retried: the provider answers a repeat with the first send.
      const idempotencyKey = `nuxt-backend:inbox-reply:${kind}:${id}:${await sha256Hex(reply)}`
      const { error } = await (await providerClient()).inboxes.threads.emails.reply({ emailAddress: support, threadId: target.threadId, emailId: target.inboxEmailId, text: reply }, { idempotencyKey })
      if (error) throw refused(error)
      await ctx.runMutation(component().markReplied, { kind, id, by: adminId })
      return null
    },
  })

  // --- email sync ----------------------------------------------------------

  /** The support address's domain at the provider, and what it still needs. */
  async function syncDomain(client: Resend, report: InboundSyncReport, host: string): Promise<boolean> {
    const held = (await client.domains.list()).data?.data.find(item => item.name.toLowerCase() === host)
    if (!held) {
      report.todo.push(`Add ${host} as a domain at the email provider, verify it and turn on receiving: the support inbox needs a domain you hold.`)
      return false
    }
    report.domain = { name: held.name, status: held.status, receiving: held.capabilities.receiving === 'enabled' }
    if (held.status !== 'verified') report.todo.push(`Verify ${held.name} at the email provider: its DNS records are not all in place.`)
    if (!report.domain.receiving) report.todo.push(`Turn on receiving for ${held.name} at the email provider, and publish its MX record with the lowest number.`)
    return true
  }

  /** The support inbox: found, or created on a domain the account holds (on a dry run, said it would be). */
  async function syncInbox(client: Resend, report: InboundSyncReport, address: string, { domainHeld, dryRun }: { domainHeld: boolean, dryRun: boolean }): Promise<void> {
    const known = await client.inboxes.get(address)
    if (known.data) {
      report.inbox = 'found'
      return
    }
    if (!isNotFound(known.error) || !domainHeld) return
    if (dryRun) {
      report.inbox = 'would-create'
      return
    }
    const made = await client.inboxes.create({ emailAddress: address, name: 'Support' })
    if (made.error) report.todo.push(`The support inbox was not created: ${made.error.message}`)
    else report.inbox = 'created'
  }

  /**
   * The webhook at `url`, this deployment's own: its events completed with
   * the two inbound ones (on a dry run, the ones it would add). Another
   * deployment's webhook in the same account is never touched.
   */
  async function syncWebhook(client: Resend, report: InboundSyncReport, { url, dryRun }: { url: string | null, dryRun: boolean }): Promise<void> {
    const route = url ? await findWebhook(client, url) : null
    if (!route) {
      report.webhook.state = 'missing'
      report.todo.push(`Create the webhook for ${url ?? 'your `/email/events` route'} at the email provider with the events \`email.received\` and \`inbox.email.received\`, and set its signing secret as EMAIL_WEBHOOK_SECRET.`)
      return
    }
    report.webhook.id = route.id
    const have = new Set<string>(route.events ?? [])
    const added = INBOUND_EVENTS.filter(event => !have.has(event))
    if (!added.length || !route.events) return
    if (dryRun) return void Object.assign(report.webhook, { state: 'would-update', added: [...added] })
    const updated = await client.webhooks.update(route.id, { events: [...route.events, ...added] })
    if (updated.error) report.todo.push(`The webhook's events were not completed: ${updated.error.message}`)
    else Object.assign(report.webhook, { state: 'updated', added: [...added] })
  }

  const syncInbound = fn.action('syncInbound', {
    policy: { access: 'internal' },
    // A dry run reads what is there and changes nothing: `doctor --fix` asks with it first.
    // `webhook` is what `email sync --webhook` said: a URL, or `off`, which leaves the webhook alone. Without it, the route on the deployment's own site.
    args: { dryRun: v.optional(v.boolean()), webhook: v.optional(v.string()) },
    returns: vInboundSyncReport,
    handler: async (_ctx, { dryRun = false, webhook = 'auto' }): Promise<InboundSyncReport> => {
      const report: InboundSyncReport = { support: support ?? null, inbox: null, domain: null, webhook: { state: 'ok', id: null, added: [] }, todo: [] }
      if (!support) {
        report.todo.push('Set `email.inbound.support` in defineBackend to name the support inbox.')
        return report
      }
      const client = await providerClient()
      const domainHeld = await syncDomain(client, report, support.slice(support.lastIndexOf('@') + 1))
      await syncInbox(client, report, support, { domainHeld, dryRun })
      if (webhook !== 'off') await syncWebhook(client, report, { url: webhookUrl(webhook), dryRun })
      return report
    },
  })

  return { replyAddress, receive, api: { submitContactMessage, getAdminInbox, replyToInbox, syncInbound } }
}
