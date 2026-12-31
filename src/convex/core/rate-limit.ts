import { DAY, HOUR, MINUTE, RateLimiter } from '@convex-dev/rate-limiter'
import type { RateLimitConfig } from '@convex-dev/rate-limiter'

/** The component reference accepted by the rate limiter (`components.rateLimiter`). */
type RateLimiterComponent = ConstructorParameters<typeof RateLimiter>[0]

/**
 * The component handle the rate limiter reads from your generated
 * `components` object (the key is picked structurally — pass the whole object).
 */
export interface RateLimiterComponents {
  rateLimiter: RateLimiterComponent
}

/**
 * The package's default rate limits — `emailOtp`, `emailOtpGlobal`,
 * `emailOtpAttempt`, `emailChange`, `billingSync`, `ai`, `aiBudget`, `aiGlobal`,
 * `admin`, `invitation`, `invitationGlobal`, `workspaceCreate`, `accountDelete`,
 * `passkeySignIn`, `passkeySignInGlobal`, `signUpOtpGlobal`, `inviteCheck`,
 * `inviteCheckGlobal`, `waitlistJoin`, `waitlistJoinGlobal`, `contact`, `contactGlobal`,
 * `inboundMail`, `inboundMailGlobal`, `report`, `reportGlobal`,
 * `reportAnonymousGlobal`, `write` and `upload` —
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
 * The three busiest deployment-wide ceilings, `emailOtpGlobal`, `aiGlobal`
 * and `passkeySignInGlobal`, apply their updates asynchronously
 * (`applyUpdates: 'asynchronously'`): a request checks the window on a
 * snapshot and queues its token, so the requests that spend one never
 * conflict over the window's single row. Under a burst the ceiling lets
 * through every request that read the window before the queue caught up,
 * so more than its rate. The queue then applies every queued spend, without
 * stopping at zero, so the window ends below zero and the overshoot is
 * taken from the next windows: a flood keeps the ceiling closed for longer
 * than one window. What bounds a flood of codes to ever new addresses in
 * front of it is `emailOtpClient`, once `PROTECTION_PROOF_SECRET` tells
 * the visitors apart.
 * An override of one of these three replaces its whole config: without
 * `applyUpdates` it is transactional again, and may be sharded; an
 * asynchronous limit can't be.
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
  /** Email OTP / verification sends — 5 per minute per address, small burst allowance. */
  emailOtp: { kind: 'token bucket', rate: 5, period: MINUTE, capacity: 5 },
  /**
   * Email OTP sends one visitor asks for — 60 per hour per client address,
   * burst 30, whichever addresses the codes go to: one script cannot spend
   * {@link DEFAULT_LIMITS.emailOtpGlobal} and keep everybody from signing in
   * with a code. Keyed as {@link DEFAULT_LIMITS.passkeySignIn} is, and only
   * on a deployment that has `PROTECTION_PROOF_SECRET`: without it, every
   * visitor shares the address of the app's server. Raise it when many
   * people sign in from one network, such as a school's.
   */
  emailOtpClient: { kind: 'token bucket', rate: 60, period: HOUR, capacity: 30 },
  /**
   * Email OTP sends across the whole deployment — 300 per hour, a fixed
   * window. The backstop the limits per address and per visitor cannot be:
   * an attacker rotating both to probe an invite gate or run up the email
   * bill hits this ceiling. A request either of them refuses spends none of it. Raise it when a launch legitimately signs in more than that.
   */
  emailOtpGlobal: { kind: 'fixed window', rate: 300, period: HOUR, applyUpdates: 'asynchronously' },
  /**
   * Code checks — 10 per hour per address, burst 10. Every route that checks
   * a code (sign-in, verification, both steps of an email change, a password
   * reset when the app has passwords) spends one while a code is waiting,
   * right or wrong, keyed by a SHA-256 of the address the code went to.
   * Better Auth refuses a code after three wrong guesses, but `emailOtp` lets
   * five new codes out a minute: without this limit, a guess loop that keeps
   * requesting codes would get fifteen guesses a minute at one address, for
   * as long as it ran. Here it gets ten an hour. Like every limit keyed by an
   * address, someone who spends it can keep that address from signing in
   * with a code for the hour — never without codes going to it, since a
   * check with no code waiting spends nothing — and a passkey still signs it
   * in.
   */
  emailOtpAttempt: { kind: 'token bucket', rate: 10, period: HOUR, capacity: 10 },
  /**
   * Email changes — 5 per hour per account. The code an email change sends to
   * the new address goes where the caller chose, so it is bounded per account
   * and then by `emailOtpGlobal`, like every other code.
   */
  emailChange: { kind: 'token bucket', rate: 5, period: HOUR, capacity: 5 },
  /**
   * Billing calls that reach the provider — 10 per minute, small burst for
   * the back-to-back syncs after checkout / top-up: per billing entity for a
   * manager's (checkout, the plan's lifecycle, invoices), per person for
   * their own (syncs, gifts, a cancellation, the EU withdrawal). Guards the
   * live provider fan-out, so a loop can't burn the provider's quota.
   */
  billingSync: { kind: 'token bucket', rate: 10, period: MINUTE, capacity: 5 },
  /**
   * Metered AI calls (the AI domain's default limit) — 30 per minute per billing
   * entity with a burst of 10. Reference by name (`limit: 'ai'`) or declare
   * your own per-feature limits and name them in `meteredAction`.
   */
  ai: { kind: 'token bucket', rate: 30, period: MINUTE, capacity: 10 },
  /**
   * Per-entity credit budget for metered AI (`defineBackend({ ai: { budget } })`) — a fixed
   * window counting **credits**, not calls: each spend consumes its cost in
   * tokens, so the window is "credits per period per billing entity". A fixed
   * window (not a bucket) because a budget is a period allowance that resets,
   * not a smoothed rate.
   *
   * The default is a generous ceiling — `defineBackend({ ai: { budget: { units, period } } })`
   * passes the app's own numbers inline and overrides it. It exists so the
   * name resolves even when a caller names the limit without configuring one.
   */
  aiBudget: { kind: 'fixed window', rate: 10_000, period: DAY },
  /**
   * What the app pays for itself, across the whole deployment — 300 per
   * hour, a fixed window, unkeyed. Every job a signed-out visitor starts
   * (`backend.ai.defineQueue({ guest })`) spends one: no credits pay for those, so
   * this window is what bounds the gateway bill a flood of visitors could
   * run up. Over it, a guest job is refused with `rate_limited`. Raise it
   * when a launch legitimately lets more visitors try than that.
   */
  aiGlobal: { kind: 'fixed window', rate: 300, period: HOUR, applyUpdates: 'asynchronously' },
  /**
   * Administrator actions — 30 per minute per administrator, burst 10. Covers
   * every `/admin/*` route that acts on somebody else (list, create, update,
   * ban/unban, set role, impersonate, revoke sessions, remove user): each is
   * one privileged call against another person's account, so the ceiling is
   * "a human working fast", not a script. `/admin/stop-impersonating` and
   * `/admin/has-permission` are deliberately exempt — the first is how an
   * administrator leaves an impersonated session and must never be throttled,
   * the second is a read-only check the console calls on render.
   */
  admin: { kind: 'token bucket', rate: 30, period: MINUTE, capacity: 10 },
  /**
   * Workspace invitations — 30 per hour per inviter, burst 10. An hour window
   * (not a minute) because what matters is the volume one account can send,
   * not its per-second rate. Per **inviter**: it bounds one account, not a
   * workspace and not the deployment — {@link DEFAULT_LIMITS.invitationGlobal}
   * is the ceiling that does.
   */
  invitation: { kind: 'token bucket', rate: 30, period: HOUR, capacity: 10 },
  /**
   * Invitations across the whole deployment — 200 per hour, a fixed window.
   * The backstop the per-inviter limit cannot be, and the counterpart of
   * `emailOtpGlobal` on the package's other outbound-email path: a workspace
   * with many members, or many accounts acting together, would otherwise put
   * 30 invitation emails per member per hour on your sending domain. Only
   * requests that already cleared `invitation` consume this, so one account's
   * refused excess never eats the shared ceiling. Raise it when a launch
   * legitimately invites more than that.
   */
  invitationGlobal: { kind: 'fixed window', rate: 200, period: HOUR },
  /**
   * Workspaces made — 10 per hour per member, burst 5. Every new workspace
   * is a billing entity: with a free plan in the catalog it becomes a
   * provider customer and gets the plan's credits, so one account must not
   * mint them in a loop. The personal workspaces the package makes spend
   * none: they share one free month per person. Per **member**, like `invitation`; the sign-in
   * limits bound how many accounts one person holds.
   */
  workspaceCreate: { kind: 'token bucket', rate: 10, period: HOUR, capacity: 5 },
  /**
   * An account's own deletion — 3 per hour per account, burst 3. Deleting
   * is final and starts an erasure across every participant, the providers
   * included: a person deletes once, so the bucket only stops a script that
   * keeps asking with a session it holds.
   */
  accountDelete: { kind: 'token bucket', rate: 3, period: HOUR, capacity: 3 },
  /**
   * Passkey sign-in challenges — 30 per minute per client address, burst 30.
   * Every passkey sign-in starts with a challenge the server stores
   * (`/passkey/generate-authenticate-options`, which needs no session): a
   * tap on "Sign in with passkey", and each sign-in page that offers
   * passkeys in the browser's autofill, again every four and a half minutes
   * while it stays open in view, a challenge lasting five. Keyed by an
   * HMAC, under the auth secret, of the client's address: the one the app's
   * server signed under `PROTECTION_PROOF_SECRET` for a request through its
   * auth proxy (clientAddressPlugin), else the one Convex wrote into
   * `x-forwarded-for`, the address that connected. Without the secret every
   * visitor through the app's server shares that server's address, so
   * {@link DEFAULT_LIMITS.passkeySignInGlobal} is the ceiling behind it.
   */
  passkeySignIn: { kind: 'token bucket', rate: 30, period: MINUTE, capacity: 30 },
  /**
   * Passkey sign-in challenges across the whole deployment — 3000 per hour,
   * a fixed window, spent after {@link DEFAULT_LIMITS.passkeySignIn}
   * allowed the request. The ceiling a caller who rotates its address meets:
   * it bounds how fast anyone can fill the verification table. At the
   * ceiling, a passkey prompt answers 429 and autofill offers no passkey;
   * email codes still sign people in. Raise it when more sign-in pages than
   * that open in an hour (a page left open in view spends about thirteen).
   */
  passkeySignInGlobal: { kind: 'fixed window', rate: 3000, period: HOUR, applyUpdates: 'asynchronously' },
  /**
   * Sign-in codes to addresses with no account yet — 200 per hour across
   * the deployment, a fixed window. Spent in place of `emailOtpGlobal` by a
   * code that would create an account while the access domain is wired, so a
   * rush of joins on a launch day never holds up existing people's codes.
   * Raise it for a launch that signs up more than that in an hour.
   */
  signUpOtpGlobal: { kind: 'fixed window', rate: 200, period: HOUR },
  /**
   * Invite checks (`checkInvite`, behind `useInvite().check` and the
   * `/invite` page) — 10 per minute per caller, burst 10: the signed-in
   * account, else the client's network address, by a hash of it. A code has
   * 50 bits, so guessing one is out of reach anyway; the limit keeps a
   * script from turning the check into a lookup, and from spending
   * everyone's {@link DEFAULT_LIMITS.inviteCheckGlobal}.
   */
  inviteCheck: { kind: 'token bucket', rate: 10, period: MINUTE, capacity: 10 },
  /**
   * Invite checks across the deployment — 1000 per hour, a fixed window:
   * the ceiling behind {@link DEFAULT_LIMITS.inviteCheck}, and the only
   * limit on a call whose network address the platform does not give.
   */
  inviteCheckGlobal: { kind: 'fixed window', rate: 1000, period: HOUR },
  /**
   * Waitlist joins (`joinWaitlist`, behind `useWaitlist().join` and
   * `<WaitlistForm>`) — 5 per hour per address, burst 3, so a script
   * cannot use the form to ask for one mailbox's codes in a loop.
   */
  waitlistJoin: { kind: 'token bucket', rate: 5, period: HOUR, capacity: 3 },
  /**
   * Waitlist joins across the deployment — 1000 per hour, a fixed window:
   * the ceiling on the form, behind {@link DEFAULT_LIMITS.waitlistJoin}.
   * The codes a join asks for spend `signUpOtpGlobal` besides.
   */
  waitlistJoinGlobal: { kind: 'fixed window', rate: 1000, period: HOUR },
  /**
   * Contact and feedback messages (`submitContactMessage`, `<ContactForm>`) —
   * 5 per hour per sender, burst 3. The sender is the signed-in account, else a
   * hash of the address typed, never the address itself, so one person cannot
   * flood the team's inbox.
   */
  contact: { kind: 'token bucket', rate: 5, period: HOUR, capacity: 3 },
  /**
   * Contact and feedback messages across the deployment — 500 per hour, a
   * fixed window: the ceiling on the form, behind {@link DEFAULT_LIMITS.contact}.
   */
  contactGlobal: { kind: 'fixed window', rate: 500, period: HOUR },
  /**
   * Inbound mail (`defineBackend({ email: { inbound } })`) — 30 per hour per sender, burst
   * 10, keyed by a hash of the sender's address. Mail past it is dropped and
   * logged (`email.inbound_rejected`, reason `rate_limited`), never answered.
   */
  inboundMail: { kind: 'token bucket', rate: 30, period: HOUR, capacity: 10 },
  /**
   * Inbound mail to one address (a workspace's, a reply address, the support
   * inbox) — 1000 per hour, a fixed window. Counted before the mail is read
   * at the provider, so a flood of one address costs that address alone;
   * mail past it is dropped and logged like the sender's.
   */
  inboundMailRecipient: { kind: 'fixed window', rate: 1000, period: HOUR },
  /**
   * Inbound mail across the deployment — 3000 per hour, a fixed window,
   * behind {@link DEFAULT_LIMITS.inboundMail} and
   * {@link DEFAULT_LIMITS.inboundMailRecipient}. Replies, workspace mail and
   * support mail each have a window of their own, and in each the mail whose
   * sender did not pass DMARC has another, so forged mail never uses up the
   * room of real senders. Past it, mail from a proven sender is put off (the
   * provider delivers it again later) and any other is dropped.
   */
  inboundMailGlobal: { kind: 'fixed window', rate: 3000, period: HOUR },
  /**
   * Content reports (`reportContent`, and each mailbox that sends notices
   * through the `report` page, `me+1@` counted as `me@`) — 10 per hour per
   * person, so nobody floods the Reports tab. A notice without an address
   * counts for the browser its bot-check proof was made for.
   */
  report: { kind: 'fixed window', rate: 10, period: HOUR },
  /**
   * Notices with an address through the public `report` page, across the
   * deployment — 500 per hour, a fixed window: the ceiling behind
   * {@link DEFAULT_LIMITS.report}.
   */
  reportGlobal: { kind: 'fixed window', rate: 500, period: HOUR },
  /**
   * Notices without an address across the deployment — 500 per hour, a fixed
   * window of their own. Only one about child sexual abuse material may leave
   * the address out, so anonymous notices never use up what everyone else's
   * need, a request to remove an intimate image among them.
   */
  reportAnonymousGlobal: { kind: 'fixed window', rate: 500, period: HOUR },

  /**
   * Signed-in writes — 120 per minute per account, burst 60. Every
   * mutation and action of the `user` and `member` builders spends one,
   * and so does each of the package's own `user` and `member` writes
   * (`updateProfile`, `grantConsent`…), keyed by the account, so one
   * session cannot write in a loop. The account's defence spends none
   * (`revokeSession`, `withdrawConsent`, `exportAccountData`, and
   * `chooseStorage` when it declines everything),
   * so a drained bucket never keeps a person from it. Override it here, or give one function `limit: '<name>'`
   * or `limit: false`.
   */
  write: { kind: 'token bucket', rate: 120, period: MINUTE, capacity: 60 },
  /**
   * Uploads — 100 per hour per account, burst 20 (`startUpload`). An upload
   * URL takes a file of any size, whatever size the browser named, and the
   * stored one is checked only once it has arrived, so this rate is what
   * bounds the bytes one account can push into storage before
   * `storage.claim` refuses them. The burst lets one batch of `useUploadQueue` through.
   */
  upload: { kind: 'token bucket', rate: 100, period: HOUR, capacity: 20 },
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
    components.rateLimiter,
    { ...DEFAULT_LIMITS, ...limits } as typeof DEFAULT_LIMITS & Limits,
  )
}

export type { RateLimitConfig }
