// The facts the packaged legal pages print, and the Privacy page of the docs
// generates from: who processes data for an app on the package, what each
// cookie and storage key the package sets is for, and the data map, the
// account-data registry regrouped by capability. Runtime-neutral (no Vue, no
// Convex runtime), so the pages, the labels they read and the docs lookups
// read one table. Brand names live here as prose; every key is neutral.

import { ACCOUNT_DATA_SOURCES, type AccountDataRecord, type AccountDataSourceKey } from './data.js'
import type { StoragePurpose } from './consent.js'
import { PUSH_WORKER_URL } from '../../email/notifications/web-push.js'

// The capability names and states as the data registry and the health route
// carry them, written out so the published types name no internal module.
type CapabilityName = AccountDataRecord['capability']
type CapabilityState = 'live' | 'test' | 'missing' | 'failing'

/** The packaged legal pages, by their key under `backend.pages`. */
export type LegalPageKey = 'privacy' | 'terms' | 'subprocessors' | 'accessibility'

/** Every legal page key, in the order a footer lists them. */
export const LEGAL_PAGE_KEYS: readonly LegalPageKey[] = ['privacy', 'terms', 'subprocessors', 'accessibility']

/**
 * The company details the legal pages are filled from
 * (`appConfig.backend.legal`). Each is optional: a page leaves out what is
 * not set, and says in development which ones are missing.
 */
export interface LegalDetails {
  /** The legal entity that runs the app: the controller of its users' data (GDPR Art. 13(1)(a)). */
  company?: string
  /** Its postal address. */
  address?: string
  /** Where people send privacy requests and report an accessibility barrier: an email address or a URL. */
  contact?: string
  /** The data protection officer's contact, when one must be appointed (GDPR Art. 37). */
  dpo?: string
  /** Its registration number, as its register writes it: a SIREN, a company number. */
  registration?: string
  /** Its VAT number, or the line that says why it charges none. */
  vat?: string
  /** Its phone number. */
  phone?: string
  /** The person responsible for what the app publishes (France's directeur de la publication). */
  director?: string
  /** Its share capital, as its register states it. */
  capital?: string
}

/**
 * The `appConfig.backend.legal` keys a page can't do without: who runs the
 * app and how to reach them. The terms of an app that takes reports also
 * name its points of contact and their languages (Digital Services Act,
 * Art. 11 and 12). A page names the missing ones in development, and
 * `doctor --prod` does before a release.
 */
export function neededLegalKeys(page: LegalPageKey, takesReports: boolean): string[] {
  if (page === 'subprocessors') return []
  return ['company', 'address', 'contact', ...(page === 'terms' && takesReports ? ['contactPoints.authorities', 'contactPoints.languages'] : [])]
}

/** One processor an app on the package hands personal data to, once its capability is in use. */
export interface Subprocessor {
  /** The capability that brings it in. */
  capability: CapabilityName
  /** Who it is, as its makers write it: a name, never translated, so the pages print it as it is. */
  name: string
  /** What it processes, in a sentence a privacy notice can carry. */
  processes: string
  /** Where it keeps the data. */
  location: string
  /** Its data processing agreement, or terms that stand for one; absent when it publishes none, or when the row names more than one provider (each Services page links theirs). */
  agreement?: string
}

/**
 * The processors, by a neutral key, in the order the pages list them. A
 * processor is listed while its capability is in use. Keep each in step
 * with its Services page, which links the same agreement.
 */
export const SUBPROCESSORS = {
  deployment: {
    capability: 'data',
    name: 'Convex',
    processes: 'Everything the app stores: accounts, sessions, workspaces, billing state, email records, uploaded files, exports and logs.',
    location: 'The region the deployment was created in: the US, the EU (Dublin), Canada or Australia.',
    agreement: 'https://www.convex.dev/legal/dpa',
  },
  host: {
    capability: 'hosting',
    name: 'Vercel',
    processes: 'Each request to the app, with its network address and browser. On another host, that host instead.',
    location: 'The functions region the app is deployed to; Vercel is a US company.',
    agreement: 'https://vercel.com/legal/dpa',
  },
  bucket: {
    capability: 'data',
    name: 'Cloudflare R2',
    processes: 'The large files people upload, such as video, and the large ones the app makes for them.',
    location: 'The place the storage bucket was created in; its provider is a US company.',
    agreement: 'https://www.cloudflare.com/cloudflare-customer-dpa/',
  },
  billing: {
    capability: 'billing',
    name: 'Polar',
    processes: 'The customer of each paying account or workspace: name, email address, billing address, payment method, orders, subscriptions and invoices. As merchant of record it sells to customers in its own name, under its own terms.',
    location: 'The US, Canada or elsewhere outside the EEA and the UK.',
    agreement: 'https://polar.sh/legal/checkout-buyer-terms',
  },
  email: {
    capability: 'email',
    name: 'Resend',
    processes: 'The emails the app sends, their delivery events, and the contacts and topics people subscribe to.',
    location: 'The US; mail leaves from the sending domain\'s region.',
    agreement: 'https://resend.com/legal/dpa',
  },
  botCheck: {
    capability: 'protection',
    name: 'Vercel BotID, Cloudflare Turnstile',
    processes: 'Signals of the browser and the request (network address, browser, TLS fingerprint) when someone signs in, signs up or sends a protected form, to tell people from bots.',
    location: 'The US, and the provider\'s network worldwide.',
  },
  webPush: {
    capability: 'notifications',
    name: 'The browsers\' push services (Apple, Google, Mozilla, Microsoft)',
    processes: 'The notifications sent to a device a person turned them on for: the device\'s push address, and each message, encrypted so the service reads only where and when it goes.',
    location: 'Each browser maker\'s own network, mostly in the US.',
  },
  aiGateway: {
    capability: 'ai',
    name: 'The AI gateway the app calls models through: the Convex AI Gateway or the Vercel AI Gateway',
    processes: 'The prompts and the answers of the AI features a person uses, which the gateway passes to the model\'s provider.',
    location: 'The US, or the EU where inference is pinned there.',
  },
  // The providers `ai.moderation` names; one of the app's own goes in `legal.processors`.
  contentSafety: {
    capability: 'ai',
    name: 'Microsoft (Azure AI Content Safety)',
    processes: 'The text and images it checks for sexual content, violence, hate and self-harm, before the app uses or shows them.',
    location: 'The Azure region of the app\'s own resource; Microsoft is a US company.',
    agreement: 'https://www.microsoft.com/licensing/docs/view/Microsoft-Products-and-Services-Data-Protection-Addendum-DPA',
  },
  secondOpinion: {
    capability: 'ai',
    name: 'OpenAI (moderation)',
    processes: 'The text and images the first check was unsure about, to check them again.',
    location: 'The US, unless the app\'s OpenAI project keeps its data elsewhere.',
    agreement: 'https://openai.com/policies/data-processing-addendum/',
  },
  monitoring: {
    capability: 'monitoring',
    name: 'Sentry',
    processes: 'Error reports and cron check-ins, scrubbed of addresses, names and credentials, with an account\'s id at most; a masked session replay only after the person allowed it.',
    location: 'The US or the EU, as the organization was created.',
    agreement: 'https://sentry.io/legal/dpa/',
  },
} as const satisfies Record<string, Subprocessor>

/** A processor's key. */
export type SubprocessorKey = keyof typeof SUBPROCESSORS

/**
 * What turns each processor on, for the docs (the Legal pages' table): the
 * env it reads. Kept apart from `SUBPROCESSORS`, which the legal pages ship to
 * the browser, so no secret's name reaches a public bundle (guarantee S13).
 */
export const SUBPROCESSOR_SETUP: Readonly<Record<SubprocessorKey, string>> = {
  deployment: '`CONVEX_DEPLOYMENT`',
  host: 'The host',
  bucket: '`STORAGE_ENDPOINT`',
  billing: '`BILLING_ACCESS_TOKEN`',
  email: '`EMAIL_API_KEY`',
  botCheck: '`PROTECTION_*`',
  webPush: '`PUSH_PUBLIC_KEY` and `PUSH_PRIVATE_KEY`',
  aiGateway: '`defineBackend({ ai: { gateway } })`: the Convex AI Gateway on a paid Convex plan, the Vercel AI Gateway with `AI_GATEWAY_API_KEY`; list the one, or both, your order names',
  contentSafety: '`defineBackend({ ai: { moderation: { contentSafety: { provider: \'azure\' } } } })`',
  secondOpinion: '`defineBackend({ ai: { moderation: { secondOpinion: { provider: \'openai\' } } } })`',
  monitoring: '`MONITORING_DSN`',
}

/** The processors that check content, by the `ai.moderation` key that names each. */
const MODERATION_PROCESSORS = ['contentSafety', 'secondOpinion'] as const satisfies readonly SubprocessorKey[]

/** A processor that checks content. */
type ModerationProcessorKey = (typeof MODERATION_PROCESSORS)[number]

/** Whether a processor is one that checks content. */
const isModerationProcessor = (key: SubprocessorKey): key is ModerationProcessorKey => (MODERATION_PROCESSORS as readonly SubprocessorKey[]).includes(key)

/**
 * The processors a moderation config brings in: each key that names a
 * provider the package ships. A provider of the app's own is the app's to list.
 *
 * @internal
 */
export function moderationProcessorsOf(moderation: Partial<Record<ModerationProcessorKey, unknown>> | undefined): ModerationProcessorKey[] {
  return MODERATION_PROCESSORS.filter(key => [moderation?.[key]].flat().some(entry => typeof entry === 'object' && entry !== null && 'provider' in entry))
}

/** The legal bases of the GDPR a purpose of the package's rests on (Art. 6(1)(b), (f), (a) and (c)). */
export type LegalBasis = 'contract' | 'legitimate' | 'consent' | 'obligation'

/** One thing the package uses personal data for. */
export interface LegalPurpose {
  /** The capability it belongs to: the privacy page lists it while the app uses that. */
  capability: CapabilityName
  /** What for, in a sentence a privacy notice can carry. */
  purpose: string
  /** The basis it usually rests on. The app's own choice goes in `legal.bases`. */
  basis: LegalBasis
}

/**
 * What the package uses personal data for, by a neutral key, each with the
 * legal basis it usually rests on: a starting point for the app's owner,
 * who decides (GDPR Art. 6 and 13(1)(c)).
 */
export const LEGAL_PURPOSES = {
  account: { capability: 'auth', purpose: 'Your account: signing you in, your profile, your workspaces and the features turned on for you.', basis: 'contract' },
  security: { capability: 'auth', purpose: 'Keeping accounts safe: your devices, your activity, limits on attempts and checks against bots.', basis: 'legitimate' },
  proofs: { capability: 'auth', purpose: 'Keeping proof of what you agreed to or withdrew.', basis: 'obligation' },
  reports: { capability: 'auth', purpose: 'Handling reports about content, our decisions and the appeals.', basis: 'obligation' },
  optional: { capability: 'auth', purpose: 'Storage the app does not need, such as preferences or a session replay, once you allow it.', basis: 'consent' },
  files: { capability: 'data', purpose: 'Storing the files you upload.', basis: 'contract' },
  purchases: { capability: 'billing', purpose: 'Selling you plans and credits, and giving you what you paid for.', basis: 'contract' },
  purchaseProofs: { capability: 'billing', purpose: 'Keeping proof of purchases, renewals and withdrawals.', basis: 'obligation' },
  fairUse: { capability: 'billing', purpose: 'Giving trials, welcome credits and referral rewards once per person.', basis: 'legitimate' },
  serviceEmail: { capability: 'email', purpose: 'Emails about your account, and answers to your messages.', basis: 'contract' },
  news: { capability: 'email', purpose: 'News and tips by email, on the topics you chose.', basis: 'consent' },
  notifications: { capability: 'notifications', purpose: 'Telling you what happened, in the app and on the devices you allow.', basis: 'contract' },
  ai: { capability: 'ai', purpose: 'Running the AI features you use.', basis: 'contract' },
  aiSafety: { capability: 'ai', purpose: 'Checking content for harm, and keeping what AI costs within limits.', basis: 'legitimate' },
  monitoring: { capability: 'monitoring', purpose: 'Finding and fixing errors.', basis: 'legitimate' },
  growth: { capability: 'analytics', purpose: 'Counting how people find the app and how far they get.', basis: 'legitimate' },
  hosting: { capability: 'hosting', purpose: 'Delivering the app to your browser.', basis: 'legitimate' },
} as const satisfies Record<string, LegalPurpose>

/** A purpose's key. */
export type LegalPurposeKey = keyof typeof LEGAL_PURPOSES

/** The purposes of the capabilities in use, each with its basis: the app's where `bases` names one, and none it turned off. */
export function purposesInUse(inUse: InUse = () => true, bases: Partial<Record<LegalPurposeKey, LegalBasis | false>> = {}): Array<{ key: LegalPurposeKey, basis: LegalBasis }> {
  return (Object.keys(LEGAL_PURPOSES) as LegalPurposeKey[]).flatMap((key) => {
    const { capability, basis } = LEGAL_PURPOSES[key]
    const used = bases[key] ?? basis
    return used && inUse(capability) ? [{ key, basis: used }] : []
  })
}

/** Whether a stored item may be written before the person agrees, or which purpose of the consent manager it waits for. */
export type StorageConsent = 'necessary' | StoragePurpose

/** One cookie or storage key the package writes in a person's browser. */
export interface BrowserStorageItem {
  /** The capability that writes it. */
  capability: CapabilityName
  /** Its name, as the browser shows it. */
  name: string
  /** `push`: the browser's push subscription for the site, and the service worker that shows its messages. */
  kind: 'cookie' | 'localStorage' | 'sessionStorage' | 'push'
  /** A cookie the page's scripts cannot read. */
  httpOnly: boolean
  /** When it is written. */
  set: string
  /** What it is for. */
  why: string
  /** How long it lasts. */
  lasts: string
  /** `necessary`: strictly necessary for what the person asked for, so written without consent (ePrivacy Art. 5(3)); else the purpose it waits for. */
  consent: StorageConsent
  /**
   * Written by the app's own production build, whatever its backend runs
   * on, so listed whatever the health says of `capability`: a production
   * build may run against a dev backend, whose hosting reads `missing`.
   */
  everyBuild?: true
}

/**
 * Every cookie and storage key the package writes, by a neutral key. The
 * auth library's cookies carry its `better-auth.` prefix, with `__Secure-`
 * in front over HTTPS. A key added to the package's browser code lands here,
 * or test/unit/legal.test.ts fails.
 */
export const BROWSER_STORAGE = {
  session: {
    capability: 'auth',
    name: 'better-auth.session_token',
    kind: 'cookie',
    httpOnly: true,
    set: 'A person signs in.',
    why: 'Keeps them signed in.',
    lasts: '7 days, renewed while they use the app.',
    consent: 'necessary',
  },
  sessionJwt: {
    capability: 'auth',
    name: 'better-auth.convex_jwt',
    kind: 'cookie',
    httpOnly: true,
    set: 'A person signs in, and as their session renews.',
    why: 'Proves to the backend who is signed in, for the pages the server renders.',
    lasts: '15 minutes.',
    consent: 'necessary',
  },
  signInCode: {
    capability: 'auth',
    name: 'better-auth.sign_in_code',
    kind: 'cookie',
    httpOnly: true,
    set: 'A person asks for a sign-in code.',
    why: 'Makes the code work only in the browser that asked for it.',
    lasts: '5 minutes.',
    consent: 'necessary',
  },
  passkeyChallenge: {
    capability: 'auth',
    name: 'better-auth-passkey',
    kind: 'cookie',
    httpOnly: true,
    set: 'A person signs in with a passkey or adds one.',
    why: 'Holds the challenge the passkey answers.',
    lasts: '5 minutes.',
    consent: 'necessary',
  },
  underAge: {
    capability: 'auth',
    name: 'better-auth.under_age',
    kind: 'cookie',
    httpOnly: true,
    set: 'Someone gives an age under the app\'s minimum at sign-up.',
    why: 'Keeps a second answer from following at once.',
    lasts: '1 day.',
    consent: 'necessary',
  },
  impersonation: {
    capability: 'auth',
    name: 'better-auth.admin_session',
    kind: 'cookie',
    httpOnly: true,
    set: 'An administrator opens the app as another account.',
    why: 'Returns the administrator to their own session when the visit ends.',
    lasts: 'The visit, 30 minutes at most.',
    consent: 'necessary',
  },
  storageChoice: {
    capability: 'auth',
    name: 'backend.storage',
    kind: 'cookie',
    httpOnly: false,
    set: 'A person answers the prompt about optional storage.',
    why: 'Remembers what they allowed and for which account, so nothing optional is stored unasked.',
    lasts: '6 months, then the prompt asks again.',
    consent: 'necessary',
  },
  lastSignIn: {
    capability: 'auth',
    name: 'better-auth.last_used_login_method',
    kind: 'cookie',
    httpOnly: false,
    set: 'A person signs in, once they allowed preferences.',
    why: 'Marks the way they signed in last, so the sign-in form can suggest it.',
    lasts: '30 days.',
    consent: 'preferences',
  },
  visitor: {
    capability: 'protection',
    name: '__Host-backend.visitor',
    kind: 'cookie',
    httpOnly: true,
    set: 'A person who is not signed in passes the bot check for something they asked the app to do, such as a free generation.',
    why: 'Counts what this browser did before signing up, and hands it to the account made here.',
    lasts: '1 year.',
    consent: 'necessary',
  },
  invite: {
    capability: 'auth',
    name: 'nuxt-backend:invite',
    kind: 'sessionStorage',
    httpOnly: false,
    set: 'A person opens an invite link or enters an invite code.',
    why: 'Keeps the invite until the sign-in that uses it.',
    lasts: 'Until the tab closes.',
    consent: 'necessary',
  },
  presence: {
    capability: 'email',
    name: 'nuxt-backend:email-presence',
    kind: 'sessionStorage',
    httpOnly: false,
    set: 'A signed-in person opens the app.',
    why: 'Tells the backend their time zone at most once a day, so emails respect their quiet hours.',
    lasts: 'Until the tab closes.',
    consent: 'necessary',
  },
  upgradeDismissed: {
    capability: 'billing',
    name: 'nuxt-backend:upgrade-dismissed',
    kind: 'localStorage',
    httpOnly: false,
    set: 'A person dismisses an upgrade prompt.',
    why: 'Keeps the prompt hidden for the time the app sets. Without preferences allowed, it is kept for the tab only.',
    lasts: 'The app\'s cool-down, a year at most.',
    consent: 'preferences',
  },
  // The chunk-load recovery's guard (RELOAD_GUARD_KEY in src/runtime/server/chunk-recovery.ts).
  chunkReload: {
    capability: 'hosting',
    everyBuild: true,
    name: 'nuxt-backend:reload',
    kind: 'sessionStorage',
    httpOnly: false,
    set: 'A page\'s code fails to load before the app starts, and the page reloads to fetch it again.',
    why: 'Keeps that page from reloading again for a minute, so a failure that persists never turns into a loop.',
    lasts: 'Until the tab closes.',
    consent: 'necessary',
  },
  pushSubscription: {
    capability: 'notifications',
    name: PUSH_WORKER_URL,
    kind: 'push',
    httpOnly: false,
    set: 'A signed-in person turns notifications on for a device and allows them in the browser.',
    why: 'The push subscription lets the app send that device notifications. The service worker, where the browser needs one, shows them and opens the app on a click; it caches nothing.',
    lasts: 'Until the person turns notifications off on the device or takes back the site\'s permission.',
    consent: 'necessary',
  },
  pushOwner: {
    capability: 'notifications',
    name: 'nuxt-backend:push',
    kind: 'localStorage',
    httpOnly: false,
    set: 'A signed-in person turns notifications on for a device.',
    why: 'Remembers whose notifications the device gets: they come back when that person signs in again, and stop when somebody else does.',
    lasts: 'Until the person turns notifications off on the device, or somebody else signs in there.',
    consent: 'necessary',
  },
  replay: {
    capability: 'monitoring',
    name: 'sentryReplaySession',
    kind: 'sessionStorage',
    httpOnly: false,
    set: 'A person allowed session replay, and the app turned it on.',
    why: 'Records, masked, the minute before an error and the rest of that visit, to find what went wrong.',
    lasts: 'Until the tab closes.',
    consent: 'replay',
  },
} as const satisfies Record<string, BrowserStorageItem>

/** A stored item's key. */
export type BrowserStorageKey = keyof typeof BROWSER_STORAGE

/**
 * Text for a person rather than a developer: an aside naming code, such as
 * `` (`defineBackend({ email: { retention } })`) ``, goes, and so does any other backtick.
 * Braces, bars and at signs go too: a label's message reads them as syntax.
 */
export function plainText(text: string): string {
  return text.replace(/ \(`[^`]*`\)/g, '').replace(/[`{}|@]/g, '').replace(/\s+/g, ' ').trim()
}

/** Whether the app uses a capability; with `connected`, whether it reaches the service its keys are for. */
export type InUse = (capability: CapabilityName, connected?: boolean) => boolean

/**
 * Whether the app uses a capability, as its health reports it: one it was
 * built with (`uses`), or whose state is any but `missing`. The state
 * alone says how a capability is set up, not whether it runs: credits, AI
 * and the inbox work before billing and web push have their keys. Only a
 * service those keys reach (`connected`) waits for them. A capability the
 * health does not name (the backend could not be reached) counts as in
 * use, so a page lists too much rather than leave a processor out.
 */
export function capabilityInUse(health: { capabilities?: Partial<Record<string, CapabilityState | string>>, uses?: readonly string[] } | null | undefined, capability: CapabilityName, connected = false): boolean {
  return health?.capabilities?.[capability] !== 'missing' || (!connected && health.uses?.includes(capability) === true)
}

/** The processors and stored items that nothing reaches before their capability's own keys are set. */
const AFTER_KEYS: ReadonlySet<string> = new Set<SubprocessorKey | BrowserStorageKey>(['billing', 'webPush', 'pushSubscription', 'pushOwner'])

/** One capability of the data map: the participants it keeps. */
export interface DataMapGroup {
  capability: CapabilityName
  participants: AccountDataSourceKey[]
}

/**
 * The data map: the account-data registry by capability, in the order the
 * registry runs its participants, each capability where its first
 * participant stands. `inUse` keeps the capabilities the app uses.
 */
export function dataMap(inUse: InUse = () => true): DataMapGroup[] {
  const groups: DataMapGroup[] = []
  for (const [key, source] of Object.entries(ACCOUNT_DATA_SOURCES) as Array<[AccountDataSourceKey, (typeof ACCOUNT_DATA_SOURCES)[AccountDataSourceKey]]>) {
    if (!inUse(source.capability)) continue
    const group = groups.find(each => each.capability === source.capability)
    if (group) group.participants.push(key)
    else groups.push({ capability: source.capability, participants: [key] })
  }
  return groups
}

/**
 * The merchant of record billing sells through, as the pages name it: the
 * `billing` processor's row is Polar's, and `BILLING_PROVIDER` (which the
 * backend's health states as `merchant`) swaps another's name and buyer
 * terms in. A provider whose buyer terms we have not confirmed links none.
 */
export const MERCHANTS = {
  polar: { name: 'Polar', agreement: 'https://polar.sh/legal/checkout-buyer-terms' },
  stripe: { name: 'Stripe' },
  dodo: { name: 'Dodo Payments', agreement: 'https://dodopayments.com/legal/buyer-terms' },
  creem: { name: 'Creem' },
} as const satisfies Record<string, { name: string, agreement?: string }>

/** Whose storage bucket large files are in, as the backend's health states it (`bucket`): the `bucket` processor's row is Cloudflare's, and Amazon's takes its place. We have not confirmed the page of Amazon's agreement, so its row links none. */
export const BUCKETS = {
  r2: { name: 'Cloudflare R2', agreement: 'https://www.cloudflare.com/cloudflare-customer-dpa/' },
  s3: { name: 'Amazon S3' },
} as const satisfies Record<string, { name: string, agreement?: string }>

/** A storage bucket's provider. */
export type BucketName = keyof typeof BUCKETS

/** A merchant of record by its `BILLING_PROVIDER` name. */
export type MerchantName = keyof typeof MERCHANTS

/** Whether a value names a merchant of record the pages know. */
export function isMerchantName(value: unknown): value is MerchantName {
  return typeof value === 'string' && Object.hasOwn(MERCHANTS, value)
}

/**
 * The processors of the capabilities in use, in list order. `moderation`
 * names the ones that check content for this app (the health states them);
 * without it all of them count, as an unknown capability does. `bucket` is
 * `false` for an app known to have no storage bucket.
 */
export function subprocessorsInUse(inUse: InUse = () => true, moderation?: readonly string[], bucket = true): SubprocessorKey[] {
  return (Object.keys(SUBPROCESSORS) as SubprocessorKey[]).filter(key => (key !== 'bucket' || bucket) && inUse(SUBPROCESSORS[key].capability, AFTER_KEYS.has(key)) && (!isModerationProcessor(key) || !moderation || moderation.includes(key)))
}

/** The stored items of the capabilities in use, and those every build writes, in list order. */
export function browserStorageInUse(inUse: InUse = () => true): BrowserStorageKey[] {
  return (Object.keys(BROWSER_STORAGE) as BrowserStorageKey[]).filter((key) => {
    const item: BrowserStorageItem = BROWSER_STORAGE[key]
    return item.everyBuild === true || inUse(item.capability, AFTER_KEYS.has(key))
  })
}
