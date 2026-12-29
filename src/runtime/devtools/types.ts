// The contract between the dev-only devtools plugin running inside the
// inspected app and the Nuxt DevTools iframe panel. Everything crossing the
// frame boundary is plain JSON data — Vue reactivity does not cross frames,
// so the panel keeps its own state and refreshes it from these snapshots.

/** Who is signed in, per `useAuth()`. */
export interface DevtoolsIdentitySnapshot {
  /** False until the auth composables attached (no client yet, or app misconfigured). */
  available: boolean
  isLoading?: boolean
  isAuthenticated?: boolean
  email?: string
  name?: string
  id?: string
}

/** Subscription state per `useBilling()`. */
export interface DevtoolsBillingSnapshot {
  isLoading: boolean
  /** Provider status (`active`, `trialing`, `past_due`, `paused`, …); absent on the free plan. */
  status?: string
  /** The plan held, by its catalog key: the free plan's without a subscription. */
  plan?: string
  /** The interval its price bills at; `null` for the free plan and a gifted one. */
  interval?: string | null
  /** The subscription ends when the paid period does. */
  cancelAtPeriodEnd: boolean
  isPaused: boolean
  /** End of the trial, ms since epoch. */
  trialEnd?: number
  /** The plan a change scheduled for the next period switches to, by its catalog key. */
  pendingPlan?: string
  /** Every subscription on record, ended ones included. */
  subscriptions?: number
}

/** What the billing entity is entitled to, per `useFeatures()`. */
export interface DevtoolsEntitlementsSnapshot {
  isLoading: boolean
  /** Granted feature keys — what `useFeatures().has()` matches. */
  features: string[]
  /** Active plan (product) ids. */
  plans: string[]
  /** Each quota's limit and use, as `useFeatures().quota()` reads it; absent until they are read. */
  quotas?: Array<{ key: string, limit: number | 'unlimited', used: number, description?: string }>
}

/** One prepaid credit meter (the `getCredits` cache row). */
export interface DevtoolsCreditMeterSnapshot {
  meterId: string
  /** The configured friendly name, when the catalog declares one. */
  name?: string
  balance: number
  credited: number
  consumed: number
}

/** The active workspace per `useWorkspace()`. */
export interface DevtoolsWorkspaceSnapshot {
  /** False while no workspace is active (or workspace state is unreachable). */
  available: boolean
  id?: string
  name?: string
  /** The signed-in user's role in it. */
  role?: string
  members?: number
  pendingInvitations?: number
  /** Workspaces the user belongs to. */
  workspaces?: number
}

/** One recent webhook delivery (the admin-only `listAdminWebhooks` row). */
export interface DevtoolsWebhookDeliverySnapshot {
  service: string
  deliveryId: string
  type?: string
  outcome: string
  note?: string
  receivedAt: number
  /**
   * Set on a tally of requests answered before their signature verified
   * (refused, or a duplicate): how many it stands for. The row's id and time
   * are the latest one's.
   */
  count?: number
  /** When an administrator last had the provider send it again. */
  replayedAt?: number
  /** Whether its provider can send it again from the app. */
  canReplay: boolean
}

/** The last replay the panel asked for: on its way, sent, or refused with why. */
export interface DevtoolsWebhookReplaySnapshot {
  service: string
  deliveryId: string
  state: 'pending' | 'done' | 'error'
  /** The refusal, in the app's words. */
  message?: string
}

/**
 * What the delivery feed answered. `readable`: the caller is an admin and
 * `webhooks` holds the log. `admins-only`: it answered `null`, as it does for
 * anyone who is no administrator (signed out included), so `webhooks`
 * stays empty. `unavailable`: the app's api is not generated yet
 * exporting `listAdminWebhooks`.
 */
export type DevtoolsWebhookFeed = 'readable' | 'admins-only' | 'unavailable'

/** The content layer (`appConfig.backend`) the shipped pages render from. */
export interface DevtoolsConfigSnapshot {
  brand: { name?: string, logo?: string }
  /** Plan keys in the display catalog. */
  plans: string[]
  /** Credit pack keys in the display catalog. */
  packs: string[]
}

/** One device session. Its token is a credential and never crosses to the panel. */
export interface DevtoolsSessionRow {
  /** The browser and OS, from the user agent. */
  device: string
  /** The session of the inspected browser. */
  current: boolean
  createdAt?: number
}

export interface DevtoolsSessionsSnapshot {
  isLoading: boolean
  error?: string
  items: DevtoolsSessionRow[]
}

/** One passkey, without its credential. */
export interface DevtoolsPasskeyRow {
  name?: string
  deviceType?: string
  backedUp?: boolean
  createdAt?: number
}

export interface DevtoolsPasskeysSnapshot {
  isLoading: boolean
  error?: string
  items: DevtoolsPasskeyRow[]
}

/** Gifts addressed to the signed-in user, by state. */
export interface DevtoolsGiftsSnapshot {
  isLoading: boolean
  received: number
  /** Paid and ready to receive. */
  unclaimed: number
  /** Already received. */
  claimed: number
}

/** The signed-in account's notifications: the newest few, with the channels each went out on. */
export interface DevtoolsNotificationsSnapshot {
  isLoading: boolean
  /** Why they could not be read; absent when they were. */
  error?: string
  unread: number
  items: Array<{
    /** The kind of event it restates. */
    type: string
    title: string
    read: boolean
    at: number
    channels: string[]
  }>
}

/** The delivery status of one email the panel looks up by id. */
export interface DevtoolsEmailLookupSnapshot {
  emailId: string
  isLoading: boolean
  /** `queued`, `sent`, `delivered`, `bounced`, …; absent when unknown. */
  status?: string
  /** The id matched an email this deployment sent. */
  found: boolean
  /** Why the status could not be read; absent when it was. */
  error?: string
}

/** Sections loaded when a panel page asks for them, not on every render. */
export type DevtoolsOnDemandSection = 'sessions' | 'passkeys' | 'gifts' | 'notifications'

/** The backend connection, from the base module's client state. */
export type DevtoolsConnectionState = 'connected' | 'reconnecting' | 'idle' | 'closed'

/** What an activity entry is about — one per snapshot section that produces them. */
export type DevtoolsActivityKind = 'auth' | 'workspace' | 'billing' | 'features' | 'credits' | 'webhook' | 'email' | 'connection'

/** `info` is routine, `warn` needs a look, `error` is a failure. */
export type DevtoolsActivityLevel = 'info' | 'warn' | 'error'

/** One change the bridge saw between two snapshots: a sign-in, a plan change, a refused webhook. */
export interface DevtoolsActivityEvent {
  /** Increasing per page load; stable keys for lists. */
  id: number
  /** When the change reached the page, ms since epoch. */
  at: number
  kind: DevtoolsActivityKind
  level: DevtoolsActivityLevel
  /** What happened, e.g. `Signed in`, `Credits changed`. */
  title: string
  /** Who or what it concerns, e.g. `ada@example.com`, `credits: 120 → 90`. */
  detail?: string
}

export interface BackendDevtoolsSnapshot {
  identity: DevtoolsIdentitySnapshot
  billing: DevtoolsBillingSnapshot
  entitlements: DevtoolsEntitlementsSnapshot
  credits: DevtoolsCreditMeterSnapshot[]
  workspace: DevtoolsWorkspaceSnapshot
  webhooks: DevtoolsWebhookDeliverySnapshot[]
  /** Absent until the panel first opens and the feed answers. */
  webhookFeed?: DevtoolsWebhookFeed
  config: DevtoolsConfigSnapshot
  /** The domains every app has (`auth`, `email`, `webhooks`) whose functions the app's `api` lacks. */
  missingNamespaces: string[]
  /** `null` while the base module's bridge is absent. */
  connection: DevtoolsConnectionState | null
  sessions?: DevtoolsSessionsSnapshot
  passkeys?: DevtoolsPasskeysSnapshot
  gifts?: DevtoolsGiftsSnapshot
  notifications?: DevtoolsNotificationsSnapshot
  emailLookup?: DevtoolsEmailLookupSnapshot
  /** The last replay the panel asked for. */
  webhookReplay?: DevtoolsWebhookReplaySnapshot
  /**
   * False until the panel first opens: the sections that need queries of
   * their own (billing, entitlements, credits, workspace, webhooks) start
   * then, so a page nobody inspects pays nothing for them.
   */
  active: boolean
  /** What changed since the page loaded, oldest first, the last 200 entries. */
  activity: DevtoolsActivityEvent[]
}

/** What the panel can ask the inspected app to load. */
export interface DevtoolsBridgeRequests {
  /** Start the sections that need queries of their own (idempotent). */
  activate(): void
  /** Load an on-demand section (later calls refresh it). */
  request(section: DevtoolsOnDemandSection): void
  /** Track one email's delivery status, replacing the previous lookup. */
  lookupEmail(emailId: string): void
  /** Ask a delivery's provider to send it again, as the signed-in administrator (`replayWebhook`); the outcome lands in `webhookReplay`. */
  replayWebhook(service: string, deliveryId: string): void
}

/** The surface the panel's iframe reads off the inspected page's window. */
export interface BackendDevtoolsBridge extends DevtoolsBridgeRequests {
  version: 3
  getSnapshot(): BackendDevtoolsSnapshot
  /** Subscribe to snapshot changes; returns an unsubscribe function. */
  on(event: 'snapshot', callback: (snapshot: BackendDevtoolsSnapshot) => void): () => void
}

/** The snapshot sections the plugin patches; `active` and `activity` belong to the bridge. */
export type DevtoolsPatchableSection = Exclude<keyof BackendDevtoolsSnapshot, 'active' | 'activity'>

/** Host-side extras the plugin uses; not part of the iframe contract. */
export interface BackendDevtoolsBridgeHost extends BackendDevtoolsBridge {
  /** Replace one section of the snapshot (plugin-side, from `watchEffect`s). */
  patch<K extends DevtoolsPatchableSection>(key: K, value: BackendDevtoolsSnapshot[K]): void
  /**
   * Whose data the page reads now: the account and its active workspace. The
   * billing, features and credits that arrive in the seconds after a change
   * are the new reader's own, and no activity.
   */
  readFor(reader: string): void
  /** Called with every activity entry kept so far, then with each new one (the Vue DevTools timeline listens). */
  onActivity(callback: (event: DevtoolsActivityEvent) => void): () => void
}
