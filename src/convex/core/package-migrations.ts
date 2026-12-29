/**
 * The package's own data migrations: what a release needs done to data an
 * earlier one wrote in the `backend` component's tables. Each is defined in
 * `components/backend/migrations.ts` and runs through the migrations
 * component nested there, which records how far each one got, so
 * `nuxt-backend upgrade` starts only the ones a deployment has not finished,
 * in this order, one after another.
 *
 * A migration changes a document only while it still needs the change, so
 * running it again, or on data written after its release, changes nothing:
 * it costs one pass over its table. A release that needs none adds nothing
 * here, as most do — new fields are optional, customers are keyed lazily on
 * their next checkout or read, and the maintenance cron prunes what is no
 * longer kept. A release that does adds one entry here and its definition
 * there (test/convex-component/package-migrations.test.ts holds the two to
 * each other).
 */
export const PACKAGE_MIGRATIONS = [
  {
    name: 'personalWorkspaces',
    table: 'user',
    since: '0.2.0',
    does: 'gives each signed-in user without a workspace the personal one their sign-in would have made',
  },
  {
    name: 'activeWorkspaces',
    table: 'session',
    since: '0.2.0',
    does: 'activates a workspace on each live session that has none, so a signed-in user need not sign in again',
  },
  // 0.7.0: 0.6's adapter mode (Stripe, Dodo, Creem), experimental there, kept
  // its own customers, orders and refunds. The billing pipeline keeps the
  // customer links, and `billing resync` reads the subscriptions and paid
  // orders of those customers back from the provider.
  // One migration a table, as each pages one.
  {
    name: 'adapterCustomers',
    table: 'billingCommerceCustomers',
    since: '0.7.0',
    does: 'moves the customer links 0.6\'s Stripe, Dodo and Creem adapters kept into the billing pipeline\'s records, so billing resync reads each customer\'s subscriptions and orders back',
  },
  {
    name: 'adapterOrders',
    table: 'billingCommerceOrders',
    since: '0.7.0',
    does: 'deletes the orders 0.6\'s Stripe, Dodo and Creem adapters kept, which the billing pipeline does not carry over',
  },
  {
    name: 'adapterReversals',
    table: 'billingCommerceReversals',
    since: '0.7.0',
    does: 'deletes the held refunds and disputes 0.6\'s Stripe, Dodo and Creem adapters kept',
  },
  {
    name: 'adapterSubscriptionStates',
    table: 'billingSubscriptionChanges',
    since: '0.7.0',
    does: 'removes the delivery state 0.6\'s Stripe, Dodo and Creem adapters noted on each subscription, which nothing reads since 0.7',
  },
  // 0.7.0: A/B experiments are removed; their rows and counts go.
  {
    name: 'experiments',
    table: 'experiments',
    since: '0.7.0',
    does: 'deletes each of 0.6\'s A/B experiments and the counts the funnel kept for it',
  },
  {
    name: 'experimentKinds',
    table: 'experimentKinds',
    since: '0.7.0',
    does: 'deletes the event kinds 0.6\'s A/B experiments counted',
  },
  {
    name: 'experimentExposures',
    table: 'experimentExposures',
    since: '0.7.0',
    does: 'deletes who saw which variant of 0.6\'s A/B experiments',
  },
  {
    name: 'exposureEvents',
    table: 'auditEvents',
    since: '0.7.0',
    does: 'deletes the activity trail\'s `experiment.exposed` rows, which said who saw which variant of 0.6\'s A/B experiments',
  },
  {
    name: 'flagWinners',
    table: 'flagOverrides',
    since: '0.7.0',
    does: 'removes the experiment winner 0.6 stored on a flag\'s override, which nothing reads since 0.7',
  },
  // 0.7.0: Polar runs on the billing pipeline, and the Polar component is no
  // longer mounted. `billing resync` then checks each link at Polar.
  {
    name: 'polarCustomers',
    table: 'billingEntitlements',
    since: '0.7.0',
    does: 'links each billing entity to the Polar customer 0.6 cached for it, so its next delivery and billing resync find it; an id that is not a Polar customer\'s is skipped',
  },
  {
    name: 'jobHolds',
    table: 'jobs',
    since: '0.7.0',
    does: 'hands back the credits a 0.6 job held while its owed charge was tried again, uncharged, and removes the owed charge, which 0.7 no longer tries',
  },
  {
    name: 'creditHolds',
    table: 'billingEntitlements',
    since: '0.7.0',
    does: 'hands back the credits an AI run held when it died before it settled, dates the holds still running so the hourly maintenance hands back any other, and removes 0.6\'s note of credits added ahead of the provider, which nothing reads since 0.7',
  },
  {
    name: 'benefitMetadata',
    table: 'billingBenefitMetadata',
    since: '0.7.0',
    does: 'deletes 0.6\'s copy of each benefit\'s metadata at the provider, which nothing reads since 0.7',
  },
  // 0.7.0: the plan quotas count in the backend component; storage's quota
  // keys move into the same table.
  {
    name: 'quotaCounters',
    table: 'quotaCounters',
    since: '0.7.0',
    does: 'moves the quota keys storage counts files and bytes under into the table the plan quotas count in',
  },
  // 0.8.0: a slug is stored in one form, and none is handed to another workspace.
  {
    name: 'workspaceSlugs',
    table: 'organization',
    since: '0.8.0',
    does: 'keeps the lower-case form of each workspace slug that has capitals for its workspace, so its mail arrives and no other can take it; no slug is changed',
  },
] as const

/** A package migration's name, the export that defines it. */
export type PackageMigrationName = typeof PACKAGE_MIGRATIONS[number]['name']

/** Where a deployment is with a package migration. */
export type PackageMigrationState = 'pending' | 'running' | 'done' | 'failed'

/** A package migration and where a deployment is with it, as `migrations:status` reports it. */
export interface PackageMigrationStatus {
  name: PackageMigrationName
  since: string
  does: string
  state: PackageMigrationState
  /** Documents its passes have read so far. */
  processed: number
  /** Why it stopped, when it failed or was canceled. */
  error?: string
}
