/**
 * The rename map: the public names a release renamed, reshaped or removed,
 * each tied to the Upgrade page section that explains it. Every API-shaped
 * name the page's Gone columns list (a composable, a component, a factory,
 * a type, a constant) that the package no longer has is in here. Coding
 * agents read it as `skills/nuxt-backend/references/renames.json` and
 * `skills/nuxt-backend-upgrade/references/upgrade.md`, which `pnpm generate`
 * writes from this list, so an agent that remembers an old name finds the
 * new one in the installed package.
 *
 * It is reference data only. `nuxt-backend upgrade` rewrites none of an
 * app's code (it repairs the scaffold and runs the package's data
 * migrations), so an entry is never a codemod: the edit is the reader's.
 *
 * While the Upgrade page lists a section, it has entries here:
 * test/docs/agent-guidance.test.ts fails while a section has none, while an
 * entry names something its section does not, and while a Gone column lists
 * a removed API name no entry carries. The previews of `main` before 0.2.0
 * renamed, reshaped and removed names of their own: those entries left with
 * their sections, which the Upgrade page at the v0.2.1 tag still lists.
 */

/**
 * What happened to a name: `renamed`, the same thing under a new name;
 * `reshaped`, the same name called or read differently, `to` showing the new
 * shape; `removed`, gone, `to` naming what to use instead, or null when
 * nothing takes its place.
 */
export type RenameChange = 'renamed' | 'reshaped' | 'removed'

/** One entry of the rename map. */
export interface Rename {
  /** The old name or call, exactly as the Upgrade page spells it. */
  from: string
  /** The new name or call, as the Upgrade page spells it; null when nothing replaces it. */
  to: string | null
  change: RenameChange
  /** The heading of the Upgrade page section that explains it, without the `## `. */
  section: string
  /** What else changes, when the new name is not a drop-in replacement. */
  note?: string
}

/** The Upgrade page, which explains every entry in one of its sections. */
export const UPGRADE_PAGE = 'https://nuxt-backend.dev/docs/ship/releases/upgrade'

/** The Upgrade page as 0.2.1 published it: every change between the previews of `main`, before 0.2.0. */
export const PREVIEW_UPGRADE_PAGE = 'https://github.com/qruto/nuxt-backend/blob/v0.2.1/website/content/docs/05.ship/6.releases/4.upgrade.md'

/** A heading's anchor on the docs site: lowercase words joined by `-`, punctuation and code ticks dropped. */
export function headingAnchor(heading: string): string {
  return heading.toLowerCase().replace(/[^\p{L}\p{N}\s-]/gu, '').trim().replace(/\s+/g, '-')
}

/** The link to the Upgrade page section a heading names. */
export function sectionUrl(section: string): string {
  return `${UPGRADE_PAGE}#${headingAnchor(section)}`
}

const IDLE_CALLS = 'An idle app makes fewer function calls, and the streaming component is yours to mount'
const CONVEX_FLOOR = 'The package requires Convex 1.49, and the workflow component moves to 0.5'
const WORKFLOW_PAGES = 'the workflow component 0.5 pages with Convex\'s own pagination: a cursor kept from before the upgrade is no longer valid, and a query that paginates anything else cannot call it'
const NUXT_FLOOR = 'The module requires Nuxt 4.7.0'
const FALLBACK_FILE = 'A composable falls back when the app lacks its backend file'
const DOCTOR_FIX = '`doctor --fix` asks before it syncs email, and a deploy runs the package\'s migrations'
const PAGE_SHAPE = 'A replaced page follows its shape, and `nuxt dev` serves its modules from a path of their own'
const PRICE_DIGITS = 'Plan switches ask first, and prices keep their currency\'s own digits'
const OWN_SENTENCE = 'An app\'s own error sentence keeps winning, and the browser\'s install banner stays'
const MEMBER_REFERRALS = 'Member tickets credit their member as a referral, and tokens leave the address bar'
const JOB_BILLING = 'A job waits for billing to catch up, and owes a charge the provider refuses for now'
const SYNC_ORGANIZATION = '`billing sync` prices every product in the organization\'s currency, and attaches the benefits a product lacks'
const LAZY_AUTH = 'The Better Auth client loads on first use, and a failed server call names its function'
const UPLOAD_RETRY = 'The upload field retries a failure, and prepares a file before it uploads'
const LABELS = 'Emails and notifications read the labels app config sets'
const SHARED_CATEGORIES = 'Moderation verdicts name shared categories'
const LAUNCH = 'A production checkout waits for billing to launch, and welcome credits come from the catalog'
const STEP_TIMEOUT = 'A job step stops its model calls at its timeout'
const MEMBER_TICKETS = 'Members bring friends with a ticket of their own, and the waitlist records the campaign'
const COLD_BALANCE = 'A job joins on a balance never read'
const REPORTS_LEGAL = 'Report forms send notices, and the legal pages fill your own'
const TUNNEL = 'Browser error reports go through a tunnel on the app\'s own origin'
const UI_TOKENS = 'The packaged UI reads its faces, lines and shadows from tokens'
const PASSKEY_UV = 'Passkeys check the person, and a ban says when it ends'
const BETTER_AUTH_17 = 'Better Auth 1.7, and a deploy for the backend\'s schema'

/**
 * Every rename, newest section first, as the Upgrade page orders them: one
 * `const` per section heading above the list, and its entries in it.
 */
export const RENAMES: readonly Rename[] = [
  // 0.7: an idle app makes fewer function calls, and the streaming component is the app's to mount.
  { from: 'app.use(persistentTextStreaming)', to: null, change: 'removed', section: IDLE_CALLS, note: 'the scaffold no longer mounts it: delete the import and the mount from `backend/convex.config.ts` in an app that never calls `ai.stream`, as the component runs a cron every minute; an app that calls it keeps the mount' },

  // 0.7: the package requires Convex 1.49, and the workflow component moves to 0.5.
  { from: '>=1.46.0 <2', to: '>=1.49.0 <2', change: 'reshaped', section: CONVEX_FLOOR, note: 'the `convex` peer range: the bundled workpool component 0.5 and `convex-helpers` 0.1.137 need Convex 1.49, so move the app to `convex` 1.49 or later' },
  { from: 'workflow.list', to: 'workflow.list', change: 'reshaped', section: CONVEX_FLOOR, note: WORKFLOW_PAGES },
  { from: 'listByName', to: 'listByName', change: 'reshaped', section: CONVEX_FLOOR, note: WORKFLOW_PAGES },
  { from: 'listSteps', to: 'listSteps', change: 'reshaped', section: CONVEX_FLOOR, note: WORKFLOW_PAGES },

  // 0.6: the module requires Nuxt 4.7.0.
  { from: '^4.6.2', to: '^4.7.0', change: 'reshaped', section: NUXT_FLOOR, note: 'the module\'s Nuxt compatibility: Nuxt 4.6 no longer builds with Vite 8.4, so move the app to Nuxt 4.7.0 or later' },

  // 0.5: a composable falls back when the app lacks its backend file.
  { from: 'api', to: '_generated/api.d.ts', change: 'reshaped', section: FALLBACK_FILE, note: 'the packaged plugin provides only the modules `_generated/api.d.ts` lists, so a namespace it doesn\'t list reads as absent and its composable falls back; an app that commits `_generated/` commits it again after adding a backend file' },

  // 0.4: doctor --fix asks before it syncs email, and a deploy runs the package's migrations.
  { from: 'doctor --fix', to: '--yes', change: 'reshaped', section: DOCTOR_FIX, note: 'the email sync is planned as a dry run and applied on a yes at a terminal or with `--yes`; without either it lists the plan and writes nothing, and a sync that fails fails `doctor --fix`' },
  { from: 'npx nuxt-backend upgrade --prod --yes', to: 'npx nuxt-backend deploy', change: 'reshaped', section: DOCTOR_FIX, note: '`deploy` and `deploy --build` run the package\'s data migrations and the workpool\'s backfill after a production push; the `upgrade --prod --yes` step after them finds nothing left, and stays only after a deploy that runs `convex deploy` itself' },

  // 0.4: a page of the packaged page's shape replaces it, and dev modules move to /_dev/.
  { from: '/_nuxt/', to: '/_dev/', change: 'reshaped', section: PAGE_SHAPE, note: 'on `nuxt dev`, an app that sets no `app.buildAssetsDir` gets its modules from `/_dev/`, and every module is served `Cache-Control: no-cache` unless the app sets its own in `vite.server.headers`; match `/_dev/` in a dev proxy rule or test matcher' },
  { from: 'r/[...slug].vue', to: 'app/pages/r/[code].vue', change: 'reshaped', section: PAGE_SHAPE, note: 'only a page of the packaged page\'s shape replaces it; a catch-all or optional page leaves the packaged page beside it' },

  // 0.4: plan switches ask first, and money follows the currency's smallest unit.
  { from: '<PricingTable>', to: 'proration: \'invoice\'', change: 'reshaped', section: PRICE_DIGITS, note: 'a subscriber\'s switch asks first and bills the difference at once; a gifted plan\'s holder checks the new plan out; `usePricing().bind.planAction` switches the same way without asking' },
  { from: '$99.00', to: '$99', change: 'reshaped', section: PRICE_DIGITS, note: 'amounts follow the currency\'s smallest unit (whole JPY, KRW and the other zero-decimal currencies, thousandths for BHD, JOD, KWD, OMR and TND), a whole amount with no decimals, in the pages and the renewal email alike; 0.3 divided every amount by 100' },

  // 0.4: an app's own labels are searched first, and the browser's install banner stays.
  { from: 'errors.unavailable', to: 'errors.unavailable_<service>', change: 'reshaped', section: OWN_SENTENCE, note: 'a refusal from a service that is down reads `errors.unavailable_<service>` when no sentence for the reason fits; the app\'s own labels are searched first, so its `errors.unavailable` keeps winning' },
  { from: 'installable', to: 'backend.installable.browserBanner: false', change: 'reshaped', section: OWN_SENTENCE, note: '`useInstallPrompt()` keeps the browser\'s install event and leaves its own banner showing; `browserBanner: false` stops the banner' },

  // 0.4: member tickets claim their member's referral on the server, and tokens stay out of the address.
  { from: 'access.memberTickets', to: 'access.memberTickets({ referrals })', change: 'reshaped', section: MEMBER_REFERRALS, note: 'pass the app\'s `setupReferrals` instance for each friend a ticket admits to be claimed as its member\'s referral, as their account is made' },
  { from: '/waitlist', to: 'the status email\'s link', change: 'reshaped', section: MEMBER_REFERRALS, note: 'the page keeps a status token in the tab, never in the address, so a bookmark no longer holds a place' },

  // A job waits for billing to catch up, owes a charge by output, and tries an empty image answer once more.
  { from: 'insufficient_credits', to: 'not_ready', change: 'reshaped', section: JOB_BILLING, note: 'a job whose first step finds no credit meter or no billing customer yet waits about five minutes, its hold taken, then fails `not_ready` (reason `not_synced` or `no_customer`); only a balance short of the credits fails `insufficient_credits`' },
  { from: 'job.charge', to: 'onOwedCharge', change: 'reshaped', section: JOB_BILLING, note: 'a refusal that may pass (no answer, `408`, `429`, `5xx`, no customer yet) leaves the charge owed: the job ends `done` with `owed`, its credits held, and the queue tries it in the background; any other `4xx` gives it up at once, the job still `done` and its hold back' },
  { from: 'NoImageGeneratedError', to: 'retryable(message)', change: 'reshaped', section: JOB_BILLING, note: 'an empty image answer is tried once more, then fails `provider_refused`; with a finish reason for safety it fails `content_blocked` at once; throw `retryable(message)` to keep four attempts' },

  // 0.3: billing sync against what the organization holds.
  { from: 'catalog priced in its pinned `currency` alone', to: 'prices: { usd: { month: 1200 }, eur: { month: 1100 } }', change: 'reshaped', section: SYNC_ORGANIZATION, note: 'every paid plan and pack carries a price in the organization\'s default currency, or `billing sync` refuses the catalog before it creates anything; `doctor` names them (`billing-currency`)' },
  { from: 'benefit attached to an existing product by hand', to: 'billing sync', change: 'reshaped', section: SYNC_ORGANIZATION, note: 'the sync attaches a credit grant or a feature a plan\'s product lacks, and the provider grants it to its current subscribers; a second credit grant on one meter, and a pack\'s missing credits, are reported as drift instead' },

  // 0.3: nuxt-convex-module 0.14 loads the Better Auth client on first use, and names a failed server call.
  { from: 'nuxt-convex-module', to: 'nuxt-convex-module@^0.14.0', change: 'reshaped', section: LAZY_AUTH, note: 'the dependency\'s range; an app that lists the base module itself moves with it' },
  { from: 'useBetterAuth().client.$store', to: '(await loadAuthClient()).$store', change: 'reshaped', section: LAZY_AUTH, note: 'a forwarding client until the auth client loads: calls ($fetch included) and use* hooks work as before; read $store.atoms or a plugin atom on the loaded client' },
  { from: 'fetchQuery', to: 'fetchQuery', change: 'reshaped', section: LAZY_AUTH, note: 'a failure\'s message starts with [CONVEX Q(module:fn)], as fetchMutation\'s and fetchAction\'s do; read getBackendError(error) rather than compare the message' },
  // 0.3: the upload field runs on the upload queue, retries a failure and prepares a file.
  { from: 'useUploadField', to: 'useUploadField({ claim, prepare })', change: 'reshaped', section: UPLOAD_RETRY, note: 'returns retry and bind.retry; a failure ends in error with Try again, a refusal in refused, and the error slot adds refused and retry' },

  // 0.3: app config's labels reach the backend as labels.generated.ts.
  { from: 'setupEmail({ paths, brand })', to: 'setupEmail({ paths, brand, labels })', change: 'reshaped', section: LABELS, note: 'import `labels` from `./labels.generated`, which `upgrade` writes; drop the copy `messages` repeated from app config' },

  // A verdict's categories are the shared ones; the classifier's codes moved to `codes`.
  { from: 'ai.moderate', to: 'ai.moderate', change: 'reshaped', section: SHARED_CATEGORIES, note: '`categories` names shared categories (`sexual`, `hate`); the classifier\'s codes (`S12`) moved to `codes`, beside `scores` and `providers`; `block` and `escalate` take either' },

  // 0.3: billing before it launches, and welcome credits.
  { from: '`unavailable` (reason `not_configured`) from a production checkout', to: '`unavailable` (reason `not_launched`)', change: 'reshaped', section: LAUNCH, note: 'only a sale on a production deployment with no token or no production catalog; every other refusal keeps `not_configured`' },
  { from: '`not_ready` (reason `no_catalog`) from a production checkout', to: '`unavailable` (reason `not_launched`)', change: 'reshaped', section: LAUNCH, note: 'a production deployment with a token whose catalog `billing sync --env production` never wrote; a sandbox one keeps `no_catalog`' },
  { from: 'billing.refundCredits in onUserCreated', to: 'credits: { meter, units, once: true }', change: 'reshaped', section: LAUNCH, note: 'welcome credits on the free plan, granted once per person on the first start, as soon as the reverse trial begins; drop the hand-rolled grant' },

  // A job step aborts its model calls at its timeout, 3 minutes by default.
  { from: 'jobs.step', to: 'jobs.step', change: 'reshaped', section: STEP_TIMEOUT, note: 'a step aborts its model calls at `timeout`, by default 3 minutes or 80% of `stallAfter`; set `timeout` for a longer step, below `stallAfter`' },
  // 0.3: member tickets, and the waitlist's campaign source.
  { from: 'access.invites.create with a label per member', to: 'access.memberTickets({ uses, lifetime })', change: 'reshaped', section: MEMBER_TICKETS, note: 're-export its `api` (`getMemberTicket`, `issueMemberTicket`) and read it with `useMemberTicket()`; drop the table of links the app kept' },
  { from: 'useWaitlist({ source })', to: 'useWaitlist({ source, campaign })', change: 'reshaped', section: MEMBER_TICKETS, note: 'the address\'s `utm_source` and `utm_campaign` follow the source; `campaign: false` records the source alone' },

  // A job joins on a balance never read, and reads it as it starts.
  { from: 'jobs.enqueue', to: 'jobs.enqueue', change: 'reshaped', section: COLD_BALANCE, note: 'a balance never read no longer refuses `not_synced`: the job joins, and its first step reads the balance or fails `insufficient_credits`; a balance read with no credit meter is still refused `not_ready`' },

  // The report form is a composable: a notice by default, the one-click report as a mode.
  { from: 'useMutation(api.admin.reportContent)', to: 'useReportForm(subject, { mode: \'quick\' })', change: 'reshaped', section: REPORTS_LEGAL, note: 'or `useReportForm(subject)` for a notice (DSA Art. 16) through `sendNotice`, with the fields it requires' },
  // The managed tunnel needs a newer SDK: the peer range moves.
  { from: '@sentry/nuxt', to: '@sentry/nuxt@^11.10.0', change: 'reshaped', section: TUNNEL, note: 'the peer range; an older SDK still reports, straight to the ingest, and the build and `doctor` warn' },
  // One attribute marks every packaged component, in place of a list of families.
  { from: '[data-auth=\'form\'], [data-pricing=\'table\'], [data-admin]', to: '[data-backend]', change: 'reshaped', section: UI_TOKENS, note: 'the outermost element of every packaged component and page; `<AppShell>` marks its own controls, not its root' },

  // 0.3: passkeys require user verification, and a ban names its end.
  { from: 'passkey(...)', to: 'authenticatorSelection: { userVerification: \'required\' }', change: 'reshaped', section: PASSKEY_UV, note: 'keep it in a passkey plugin of your own; the package\'s requires it, and refuses a passkey a security key with no PIN saved under 0.2' },
  { from: 'customResolveMethod: resolveSignInMethod', to: null, change: 'removed', section: PASSKEY_UV, note: 'deprecated, still exported until a later minor release: Better Auth 1.7 names a code sign-in `email-otp` itself' },
  { from: 'admin.bannedUserMessage', to: 'errors.forbidden_banned_until', change: 'reshaped', section: PASSKEY_UV, note: 'the refusal carries `until`; word it with the `errors.forbidden_banned` and `errors.forbidden_banned_until` labels, since a message of your own drops `until`' },

  // 0.3: Better Auth 1.7.
  { from: 'getIp', to: 'getIP', change: 'reshaped', section: BETTER_AUTH_17, note: 'Better Auth\'s own rename in `better-auth/api`, not a name of this package' },
  { from: 'authOptions', to: 'better-auth@>=1.7.16 <1.8.0', change: 'reshaped', section: BETTER_AUTH_17, note: 'a Better Auth plugin added through it must support 1.7; deploy the backend for the new schema, then `nuxt-backend upgrade`' },
]
