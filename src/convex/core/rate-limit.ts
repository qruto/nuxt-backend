import { DAY, HOUR, MINUTE, RateLimiter } from '@convex-dev/rate-limiter'
import type { RateLimitConfig } from '@convex-dev/rate-limiter'

/** The component reference `RateLimiter` takes. */
type RateLimiterComponent = ConstructorParameters<typeof RateLimiter>[0]

/** The `backend` component as the limits read it: the rate limiter nested in it. */
export interface RateLimiterComponents {
  backend: { rateLimiter: RateLimiterComponent }
}

/**
 * The package's default rate limits — `emailOtp`, `emailOtpGlobal`,
 * `emailOtpAttempt`, `emailChange`, `billingSync`, `ai`, `aiBudget`, `aiGlobal`,
 * `admin`, `invitation`, `invitationGlobal`, `workspaceCreate`, `accountDelete`,
 * `passkeySignIn`, `passkeySignInGlobal`, `signUpOtpGlobal`, `inviteCheck`,
 * `inviteCheckGlobal`, `waitlistJoin`, `waitlistJoinGlobal`, `contact`, `contactGlobal`,
 * `inboundMail`, `inboundMailGlobal`, `report`, `reportGlobal`,
 * `reportAnonymousGlobal`, `cancellation`, `cancellationGlobal`, `write`,
 * `upload`, `apiKey`, `apiWorkspace`, `apiKeyCreate`, `agentRequest` and
 * `agentCall` —
 * guarding the flows the package itself drives.
 * Keyed per email/entity/caller at the call site (e.g. `limit(ctx,
 * 'emailOtp', { key: hash })`); the `*Global` ones are unkeyed. Extend or
 * override any of them under the `limits` key of `defineBackend`.
 *
 * Deliberately small: `emailOtp` throttles code *sends* and
 * `emailOtpAttempt` code *checks*, per address (Better Auth's own
 * `allowedAttempts` bounds the guesses at one code, but a new code is one
 * request away), `emailOtpClient` caps the sends one visitor asks for,
 * `emailOtpGlobal` those of the whole deployment,
 * `billingSync` guards the live provider fan-out, `ai`/`aiBudget`
 * back the metered-action and credit-budget surfaces, `aiGlobal` caps what
 * the app pays for itself (guest jobs), and
 * `admin`/`invitation`/`emailChange` cover the signed-in routes where one
 * caller acts on *other* people or addresses, `workspaceCreate` the route
 * that makes a billing entity, `accountDelete` an account's own deletion —
 * see the auth domain's route
 * limits — and `passkeySignIn`/
 * `passkeySignInGlobal` the routes anyone may call without a session. The package is passwordless: in an
 * app that turns passwords on, the password routes spend these two as well,
 * and `emailOtpAttempt` per account where a signed-in caller's password is
 * checked. Override them for tighter ones.
 *
 * The busiest deployment-wide ceilings, `emailOtpGlobal`,
 * `signUpOtpGlobal`, `aiGlobal` and `passkeySignInGlobal`, are split over ten
 * rows (`shards: 10`), so the requests that spend one at the same moment
 * rarely write the same row and wait for each other. A request takes from the
 * fuller of two shards picked at random: the ceiling is never passed, and
 * close to it a request may be refused while another shard has a little left.
 * An override replaces the whole config, so keep `shards` in it for a busy
 * app, with a rate of ten for each shard or more. What bounds a flood of codes
 * to ever new addresses in front of the ceiling is `emailOtpClient`, once
 * `PROTECTION_PROOF_SECRET` tells the visitors apart.
 *
 * ## Covering other auth routes
 *
 * These names throttle the routes the package wires itself. Better Auth's own
 * per-path limiter is off by default: it counts in memory, which on Convex
 * lasts one function call. To throttle another route through it, turn it on
 * with a durable storage, straight from your auth options:
 *
 * ```ts
 * defineBackend({
 *   ...config,
 *   auth: {
 *     authOptions: {
 *       rateLimit: {
 *         enabled: true,
 *         storage: 'database',
 *         customRules: { '/organization/create': { window: 60, max: 5 } },
 *       },
 *     },
 *   },
 * })
 * ```
 *
 * That limiter counts per IP inside the auth request; the named limits here
 * count per identity and are enforced before the route runs.
 */
export const DEFAULT_LIMITS = {
  /** Email codes (sign-in and verification) sent to one address. */
  emailOtp: { kind: 'token bucket', rate: 5, period: MINUTE, capacity: 5 },
  /**
   * Email codes one visitor asks for, per client address, whichever addresses
   * the codes go to. One script cannot spend
   * {@link DEFAULT_LIMITS.emailOtpGlobal} and keep everybody from signing in
   * with a code. Keyed as {@link DEFAULT_LIMITS.passkeySignIn} is, and only on
   * a deployment that has `PROTECTION_PROOF_SECRET`: without it, every visitor
   * shares the address of the app's server. Raise it when many people sign in
   * from one network, such as a school's.
   */
  emailOtpClient: { kind: 'token bucket', rate: 60, period: HOUR, capacity: 30 },
  /**
   * Email codes sent across the whole deployment. The backstop the limits per
   * address and per visitor cannot be: an attacker rotating both to probe an
   * invite gate or run up the email bill hits this ceiling. A request either of
   * them refuses spends none of it. Raise it when a launch legitimately signs
   * in more than that.
   */
  emailOtpGlobal: { kind: 'fixed window', rate: 300, period: HOUR, shards: 10 },
  /**
   * Checks of an emailed code, per address. Every route that checks a code
   * (sign-in, verification, both steps of an email change, a password reset
   * when the app has passwords) spends one while a code is waiting, right or
   * wrong, keyed by a SHA-256 of the address the code went to. Better Auth
   * refuses a code after three wrong guesses, but `emailOtp` lets five new
   * codes out a minute: without this limit, a guess loop that keeps requesting
   * codes would get fifteen guesses a minute at one address, for as long as it
   * ran. Here it gets ten an hour. Like every limit keyed by an address,
   * someone who spends it can keep that address from signing in with a code for
   * the hour. That takes codes going to it, since a check with no code waiting
   * spends nothing, and a passkey still signs it in.
   */
  emailOtpAttempt: { kind: 'token bucket', rate: 10, period: HOUR, capacity: 10 },
  /**
   * Email changes, per account. The code an email change sends to the new
   * address goes where the caller chose, so it is bounded per account and then
   * by `emailOtpGlobal`, like every other code.
   */
  emailChange: { kind: 'token bucket', rate: 5, period: HOUR, capacity: 5 },
  /**
   * Billing calls that reach the provider, per billing entity for a manager's
   * calls and per person for their own. A manager's are checkout, the plan's
   * lifecycle and invoices. A person's own are syncs, gifts, a cancellation and
   * the EU withdrawal. The small burst is for the back-to-back syncs after a
   * checkout or a top-up. Guards the live provider fan-out, so a loop can't
   * burn the provider's quota.
   */
  billingSync: { kind: 'token bucket', rate: 10, period: MINUTE, capacity: 5 },
  /**
   * Metered AI calls, per billing entity: the AI domain's default limit.
   * Reference by name (`limit: 'ai'`) or declare your own per-feature limits
   * and name them in `meteredAction`.
   */
  ai: { kind: 'token bucket', rate: 30, period: MINUTE, capacity: 10 },
  /**
   * The credit budget for metered AI, per billing entity
   * (`defineBackend({ ai: { budget } })`): it counts **credits**, not calls. Each spend consumes its
   * cost in tokens, so the window is "credits per period per billing entity". A
   * fixed window (not a bucket) because a budget is a period allowance that
   * resets, not a smoothed rate.
   *
   * The default is a generous ceiling — `defineBackend({ ai: { budget: { units, period } } })`
   * passes the app's own numbers inline and overrides it. It exists so the
   * name resolves even when a caller names the limit without configuring one.
   */
  aiBudget: { kind: 'fixed window', rate: 10_000, period: DAY },
  /**
   * AI the app pays for itself, across the whole deployment: guest jobs, and
   * the chat replies billed to the app. Every job a signed-out visitor starts
   * (`backend.ai.defineQueue({ guest })`) spends one: no credits pay for those,
   * so this window is what bounds the gateway bill a flood of visitors could run
   * up. Over it, a guest job is refused with `rate_limited`. Raise it when a
   * launch legitimately lets more visitors try than that.
   */
  aiGlobal: { kind: 'fixed window', rate: 300, period: HOUR, shards: 10 },
  /**
   * Administrator actions on somebody else, per administrator. Covers every
   * `/admin/*` route that acts on somebody else (list, create, update,
   * ban/unban, set role, impersonate, revoke sessions, remove user): each is
   * one privileged call against another person's account, so the ceiling is "a
   * human working fast", not a script. `/admin/stop-impersonating` and
   * `/admin/has-permission` are deliberately exempt: the first is how an
   * administrator leaves an impersonated session and must never be throttled,
   * the second is a read-only check the console calls on render.
   */
  admin: { kind: 'token bucket', rate: 30, period: MINUTE, capacity: 10 },
  /**
   * Workspace invitations, per inviter. An hour window (not a minute) because
   * what matters is the volume one account can send, not its per-second rate.
   * Per **inviter**: it bounds one account, not a workspace and not the
   * deployment. {@link DEFAULT_LIMITS.invitationGlobal} is the ceiling that
   * does.
   */
  invitation: { kind: 'token bucket', rate: 30, period: HOUR, capacity: 10 },
  /**
   * Workspace invitations across the whole deployment. The backstop the
   * per-inviter limit cannot be, and the counterpart of `emailOtpGlobal` on the
   * package's other outbound-email path: a workspace with many members, or many
   * accounts acting together, would otherwise put 30 invitation emails per
   * member per hour on your sending domain. Only requests that already cleared
   * `invitation` consume this, so one account's refused excess never eats the
   * shared ceiling. Raise it when a launch legitimately invites more than that.
   */
  invitationGlobal: { kind: 'fixed window', rate: 200, period: HOUR },
  /**
   * Workspaces made, per member. Every new workspace is a billing entity: with
   * a free plan in the catalog it becomes a provider customer and gets the
   * plan's credits, so one account must not mint them in a loop. The personal
   * workspaces the package makes spend none: they share one free month per
   * person. Per **member**, like `invitation`; the sign-in limits bound how
   * many accounts one person holds.
   */
  workspaceCreate: { kind: 'token bucket', rate: 10, period: HOUR, capacity: 5 },
  /**
   * An account's own deletion, per account. Deleting is final and starts an
   * erasure across every participant, the providers included: a person deletes
   * once, so the bucket only stops a script that keeps asking with a session it
   * holds.
   */
  accountDelete: { kind: 'token bucket', rate: 3, period: HOUR, capacity: 3 },
  /**
   * Passkey sign-in challenges, per client address. Every passkey sign-in
   * starts with a challenge the server stores
   * (`/passkey/generate-authenticate-options`, which needs no session): a tap
   * on "Sign in with passkey", and each sign-in page that offers passkeys in
   * the browser's autofill, again every four and a half minutes while it stays
   * open in view, a challenge lasting five. Keyed by an HMAC, under the auth
   * secret, of the client's address: the one the app's server signed under
   * `PROTECTION_PROOF_SECRET` for a request through its auth proxy
   * (clientAddressPlugin), else the one Convex wrote into `x-forwarded-for`,
   * the address that connected. Without the secret every visitor through the
   * app's server shares that server's address, so
   * {@link DEFAULT_LIMITS.passkeySignInGlobal} is the ceiling behind it.
   */
  passkeySignIn: { kind: 'token bucket', rate: 30, period: MINUTE, capacity: 30 },
  /**
   * Passkey sign-in challenges across the whole deployment, spent after
   * {@link DEFAULT_LIMITS.passkeySignIn} allowed the request. The ceiling a
   * caller who rotates its address meets: it bounds how fast anyone can fill
   * the verification table. At the ceiling, a passkey prompt answers 429 and
   * autofill offers no passkey; email codes still sign people in. Raise it when
   * more sign-in pages than that open in an hour (a page left open in view
   * spends about thirteen).
   */
  passkeySignInGlobal: { kind: 'fixed window', rate: 3000, period: HOUR, shards: 10 },
  /**
   * Sign-in codes to addresses with no account yet, across the whole
   * deployment. Spent in place of `emailOtpGlobal` by a code that would create
   * an account while the access domain is wired, so a rush of joins on a launch
   * day never holds up existing people's codes. Raise it for a launch that
   * signs up more than that in an hour.
   */
  signUpOtpGlobal: { kind: 'fixed window', rate: 200, period: HOUR, shards: 10 },
  /**
   * Invite checks, per caller (`checkInvite`, behind `useInvite().check` and
   * the `/invite` page). The caller is the signed-in account, else the client's
   * network address, by a hash of it. A code has 50 bits, so guessing one is
   * out of reach anyway; the limit keeps a script from turning the check into a
   * lookup, and from spending everyone's
   * {@link DEFAULT_LIMITS.inviteCheckGlobal}.
   */
  inviteCheck: { kind: 'token bucket', rate: 10, period: MINUTE, capacity: 10 },
  /**
   * Invite checks across the whole deployment: the ceiling behind
   * {@link DEFAULT_LIMITS.inviteCheck}. It is the only limit on a call whose
   * network address the platform does not give.
   */
  inviteCheckGlobal: { kind: 'fixed window', rate: 1000, period: HOUR },
  /**
   * Waitlist joins, per address (`joinWaitlist`, behind `useWaitlist().join`
   * and `<WaitlistForm>`). A script cannot use the form to ask for one
   * mailbox's codes in a loop.
   */
  waitlistJoin: { kind: 'token bucket', rate: 5, period: HOUR, capacity: 3 },
  /**
   * Waitlist joins across the whole deployment: the ceiling on the form, behind
   * {@link DEFAULT_LIMITS.waitlistJoin}. The codes a join asks for spend
   * `signUpOtpGlobal` besides.
   */
  waitlistJoinGlobal: { kind: 'fixed window', rate: 1000, period: HOUR },
  /**
   * Contact and feedback messages, per sender (`submitContactMessage`,
   * `<ContactForm>`). The sender is the signed-in account, else a hash of the
   * address typed, never the address itself, so one person cannot flood the
   * team's inbox.
   */
  contact: { kind: 'token bucket', rate: 5, period: HOUR, capacity: 3 },
  /**
   * Contact and feedback messages across the whole deployment: the ceiling on
   * the form, behind {@link DEFAULT_LIMITS.contact}.
   */
  contactGlobal: { kind: 'fixed window', rate: 500, period: HOUR },
  /**
   * Inbound mail, per sender (`defineBackend({ email: { inbound } })`), keyed
   * by a hash of the sender's address. Mail past it is dropped and logged
   * (`email.inbound_rejected`, reason `rate_limited`), never answered.
   */
  inboundMail: { kind: 'token bucket', rate: 30, period: HOUR, capacity: 10 },
  /**
   * Inbound mail to one address of the app: a workspace's, a reply address or
   * the support inbox. Counted before the mail is read at the provider, so a
   * flood of one address costs that address alone; mail past it is dropped and
   * logged like the sender's.
   */
  inboundMailRecipient: { kind: 'fixed window', rate: 1000, period: HOUR },
  /**
   * Inbound mail across the whole deployment, behind
   * {@link DEFAULT_LIMITS.inboundMail} and
   * {@link DEFAULT_LIMITS.inboundMailRecipient}. Replies, workspace mail and
   * support mail each have a window of their own, and in each the mail whose
   * sender did not pass DMARC has another, so forged mail never uses up the
   * room of real senders. Past it, mail from a proven sender is put off (the
   * provider delivers it again later) and any other is dropped.
   */
  inboundMailGlobal: { kind: 'fixed window', rate: 3000, period: HOUR },
  /**
   * Content reports, per person: `reportContent`, and notices each mailbox
   * sends through the `report` page (`me+1@` counts as `me@`). One person
   * cannot flood the Reports tab. A notice without an address counts for the browser its
   * bot-check proof was made for.
   */
  report: { kind: 'fixed window', rate: 10, period: HOUR },
  /**
   * Notices with an address through the public `report` page, across the whole
   * deployment: the ceiling behind {@link DEFAULT_LIMITS.report}.
   */
  reportGlobal: { kind: 'fixed window', rate: 500, period: HOUR },
  /**
   * Notices without an address across the whole deployment, in a window of
   * their own. Only one about child sexual abuse material may leave the address
   * out, so anonymous notices never use up what everyone else's need, a request
   * to remove an intimate image among them.
   */
  reportAnonymousGlobal: { kind: 'fixed window', rate: 500, period: HOUR },
  /**
   * Cancellations through the public `cancel` page, per mailbox (`me+1@`
   * counts as `me@`): each sends that mailbox a confirmation.
   */
  cancellation: { kind: 'fixed window', rate: 5, period: HOUR },
  /** Cancellations through the `cancel` page across the whole deployment: the ceiling behind {@link DEFAULT_LIMITS.cancellation}. */
  cancellationGlobal: { kind: 'fixed window', rate: 500, period: HOUR },

  /**
   * Signed-in writes, per account. Every mutation and action of the `user` and
   * `member` builders spends one, and so does each of the package's own `user`
   * and `member` writes (`updateProfile`, `grantConsent`…), keyed by the
   * account, so one session cannot write in a loop. The account's defence
   * spends none (`revokeSession`, `withdrawConsent`, `exportAccountData`, and
   * `chooseStorage` when it declines everything), so a drained bucket never
   * keeps a person from it. Override it here, or give one function
   * `limit: '<name>'` or `limit: false`.
   */
  write: { kind: 'token bucket', rate: 120, period: MINUTE, capacity: 60 },
  /**
   * Uploads, per account (`startUpload`). An upload URL takes a file of any
   * size, whatever size the browser named, and the size is checked only once
   * it has arrived, so this rate is what bounds the bytes one account can push
   * into storage before `storage.claim` refuses them. The burst lets one batch
   * of `useUploadQueue` through.
   */
  upload: { kind: 'token bucket', rate: 100, period: HOUR, capacity: 20 },
  /**
   * Calls of the API, per key. Every call spends one before anything runs, so
   * a loop in somebody's integration is turned away with `Retry-After`. An
   * endpoint that writes may spend a tighter one of its own beside it
   * (`key.mutation({ limit })`).
   */
  apiKey: { kind: 'token bucket', rate: 120, period: MINUTE, capacity: 60 },
  /** Calls of the API, per workspace, all its keys together: more keys are not more calls. */
  apiWorkspace: { kind: 'token bucket', rate: 600, period: MINUTE, capacity: 200 },
  /** API keys made and secrets replaced, per workspace. Turning a key off spends nothing. */
  apiKeyCreate: { kind: 'token bucket', rate: 10, period: HOUR, capacity: 10 },
  /**
   * Requests to connect an AI assistant, per account. Opening the consent
   * page may fetch the metadata document of the app that asks, from an
   * address a stranger wrote (`reviewConnection`), so one account can't
   * have the backend call others in a loop.
   */
  agentRequest: { kind: 'token bucket', rate: 30, period: HOUR, capacity: 10 },
  /**
   * Tool calls of AI assistants, per person, all the ones they connected
   * together. An assistant that loops is told to wait, in words its model
   * reads, and nobody else's is held up.
   */
  agentCall: { kind: 'token bucket', rate: 120, period: MINUTE, capacity: 60 },
} as const satisfies Record<string, RateLimitConfig>

/**
 * Configure the {@link https://www.convex.dev/components/rate-limiter | Rate
 * Limiter} component, pre-seeded with {@link DEFAULT_LIMITS}. Pass extra
 * named limits to cover your own application functions; they are merged with
 * (and can override) the package defaults.
 *
 * @example
 * ```ts
 * import { defineBackend, MINUTE } from 'nuxt-backend/server'
 * import { config } from './config.generated'
 *
 * export const backend = defineBackend({
 *   ...config,
 *   limits: { sendMessage: { kind: 'token bucket', rate: 30, period: MINUTE, capacity: 5 } },
 * })
 * ```
 */
export function setupRateLimiter<
  Limits extends Record<string, RateLimitConfig> = Record<never, never>,
>(
  components: RateLimiterComponents,
  limits?: Limits,
): RateLimiter<typeof DEFAULT_LIMITS & Limits> {
  // Intersect the default and custom limit types so callers keep autocomplete
  // and known-name typing on `.limit(ctx, 'yourLimit')` (no inline `config`
  // required) for both the package defaults and their own limits.
  return new RateLimiter<typeof DEFAULT_LIMITS & Limits>(
    components.backend.rateLimiter,
    { ...DEFAULT_LIMITS, ...limits } as typeof DEFAULT_LIMITS & Limits,
  )
}

export type { RateLimitConfig }
