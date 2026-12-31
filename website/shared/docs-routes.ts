/**
 * The docs' route table: where every page lives, and where the pages and
 * the links of the last release went.
 *
 * - `content.config.ts` builds the `docs` collection from DOCS_SOURCES.
 * - server/middleware/docs-redirects.ts answers DOCS_REDIRECTS, the aliases
 *   and the short links, for the HTML route and both Markdown twins
 *   (`<from>.md`, `/raw<from>.md`), on the server alone;
 *   shared/agent-surfaces.ts builds the llms.txt sections from DOCS_TABS.
 * - `plugins/docs-fragments.client.ts` sends the old anchors in
 *   DOCS_FRAGMENT_MOVES (shared/docs-fragment-moves.ts, a module of its own
 *   so the browser loads it only for a URL with a fragment) to the page
 *   their section moved to.
 * - The TypeDoc output (scripts/typedoc-reference.mjs) writes the generated
 *   reference at REFERENCE_DIR and links it at REFERENCE_ROUTE.
 * - test/docs/docs-structure.test.ts holds it to its promises: every page the
 *   last release served and every link its package prints still lands, every
 *   target exists, no redirect leads to another, every folder route answers.
 *
 * No imports, so plain Node (that output) can load it as well as Nuxt.
 */

/** Where the generated API reference is served. */
export const REFERENCE_ROUTE = '/docs/reference/api'

/** The page of the auto-imported composables, each at its name's heading. */
export const COMPOSABLES_PAGE = '/docs/reference/nuxt/composables'

/**
 * The import paths with a few exports each. They have no page of their own:
 * each is a section of the API reference's first page, under this anchor.
 */
export const REFERENCE_SECTIONS: Record<string, string> = {
  'module': 'nuxt-backend',
  'access': 'nuxt-backendaccess',
  'app': 'nuxt-backendapp',
  'auth-config': 'nuxt-backendauthconfig',
  'convex-config': 'nuxt-backendconvexconfig',
  'eslint': 'nuxt-backendeslint',
  'http': 'nuxt-backendhttp',
  'test-utils': 'nuxt-backendtest-utils',
}

/** The folder TypeDoc writes it to, under website/content. */
export const REFERENCE_DIR = 'docs/10.reference/10.api'

/**
 * The `docs` collection's sources, relative to website/content. A file's
 * route is the source prefix plus its path below the include's fixed part,
 * with the numeric `N.` ordering prefixes dropped. (The homepage,
 * content/index.md, is Docus's `landing` collection.)
 */
export const DOCS_SOURCES: Array<{ include: string, exclude?: string[], prefix: string }> = [
  { include: 'docs/**', prefix: '/docs' },
]

/** The six tabs, in order: the header shows them, and llms.txt has one section each (Build one per group, BUILD_GROUPS). */
export const DOCS_TABS: Array<{ title: string, path: string }> = [
  { title: 'Start', path: '/docs/start' },
  { title: 'Build', path: '/docs/build' },
  { title: 'Test', path: '/docs/test' },
  { title: 'Ship', path: '/docs/ship' },
  { title: 'Operate', path: '/docs/operate' },
  // The generated API reference under it is left out of llms.txt's links and
  // so out of llms-full.txt (shared/agent-surfaces.ts); /sitemap.md lists it.
  { title: 'Reference', path: '/docs/reference' },
]

/** Build's groups, in the sidebar's order: llms.txt gives each a section of its own. */
export const BUILD_GROUPS: Array<{ title: string, path: string }> = [
  { title: 'Auth & accounts', path: '/docs/build/auth' },
  { title: 'Billing', path: '/docs/build/billing' },
  { title: 'Email & notifications', path: '/docs/build/email' },
  { title: 'AI', path: '/docs/build/ai' },
  { title: 'Data & files', path: '/docs/build/data' },
  { title: 'Growth', path: '/docs/build/growth' },
  { title: 'UI', path: '/docs/build/ui' },
]

/** Where the reference of the import path with this slug is: its own page, or a section of the first one (`app` → `#nuxt-backendapp`). */
export function referencePage(slug: string): string {
  return REFERENCE_SECTIONS[slug] ? `${REFERENCE_ROUTE}#${REFERENCE_SECTIONS[slug]}` : `${REFERENCE_ROUTE}/${slug}`
}

/**
 * The routes that are no page: the folders without a landing of their own,
 * and the pages that are gone since the last release.
 */
export const DOCS_REDIRECTS: Array<{ from: string, to: string }> = [
  // Folders that open on a page of theirs.
  { from: '/docs', to: '/docs/start' },
  { from: '/docs/start/concepts', to: '/docs/start/concepts/how-it-works' },
  { from: '/docs/operate/releases', to: '/docs/operate/releases/changelog' },
  { from: '/docs/reference/configuration', to: '/docs/reference/configuration/module-options#where-each-setting-lives' },
  // 0.9.0: Capabilities lists every feature, and Composables is the one page of the composables.
  { from: '/docs/reference/feature-map', to: '/docs/reference/capabilities' },
  { from: '/docs/reference/cheat-sheet', to: '/docs/reference' },
  { from: `${REFERENCE_ROUTE}/composables`, to: COMPOSABLES_PAGE },
]

/** Guessable short URLs, always temporary: a page they name can move. */
export const DOCS_ALIASES: Record<string, string> = {
  '/install': '/docs/start/installation',
  '/quickstart': '/docs/start/quickstart',
  '/features': '/docs/reference/capabilities',
  '/docs/features': '/docs/reference/capabilities',
  '/cli': '/docs/reference/cli',
  '/doctor': '/docs/reference/cli#doctor',
  '/reference': REFERENCE_ROUTE,
  '/docs/workspaces': '/docs/build/auth/workspaces',
  '/docs/credits': '/docs/build/billing/credits',
  '/docs/pricing': '/docs/build/billing/pricing-page',
  '/docs/files': '/docs/build/data/files',
  '/docs/mcp': '/docs/build/auth/accounts/assistants',
  '/docs/notifications': '/docs/build/email/notifications',
  '/docs/composables': '/docs/reference/nuxt/composables',
  '/docs/cli': '/docs/reference/cli',
  '/docs/devtools': '/docs/start/dev-loop#see-your-backend-in-devtools',
  '/docs/testing': '/docs/test',
  '/docs/deploy': '/docs/ship/deploy',
  '/docs/api': REFERENCE_ROUTE,
  '/docs/upgrade': '/docs/operate/releases/upgrade',
  '/docs/changelog': '/docs/operate/releases/changelog',
  '/changelog': '/docs/operate/releases/changelog',
  '/docs/stability': '/docs/operate/releases/stability',
  '/privacy': '/docs/operate/releases/site-privacy',
  '/docs/tutorial': '/docs/start/tutorial',
  '/docs/compliance': '/docs/ship/compliance',
}

/** Where the error catalog is documented, one anchor per code. */
const ERRORS_PAGE = '/docs/reference/backend/errors'

/**
 * The error codes `BACKEND_ERRORS` (src/convex/errors.ts) holds, spelled out
 * here because this file imports nothing. test/unit/error-catalog.test.ts
 * keeps the two lists equal.
 */
export const ERROR_CODES = [
  'unauthenticated',
  'forbidden',
  'reauthentication_required',
  'no_workspace',
  'not_found',
  'rate_limited',
  'insufficient_credits',
  'feature_required',
  'quota_exceeded',
  'invalid_input',
  'not_ready',
  'unavailable',
] as const

// generated:generated-sections (pnpm docs:lookups, from scripts/docs-lookups/sections.mjs)
/**
 * The search sections the docs lookups generate from the code, which search
 * ranks below the sections written by hand (shared/search-ranking.ts),
 * written here by `pnpm docs:lookups`.
 */
export const GENERATED_SECTIONS: readonly string[] = [
  '/docs/build/auth/access/step-up#which-actions-ask',
  '/docs/build/billing/providers#capabilities',
  '/docs/reference/backend/component#functions',
  '/docs/reference/backend/component#tables',
  '/docs/reference/backend/errors#feature_required',
  '/docs/reference/backend/errors#forbidden',
  '/docs/reference/backend/errors#insufficient_credits',
  '/docs/reference/backend/errors#invalid_input',
  '/docs/reference/backend/errors#no_workspace',
  '/docs/reference/backend/errors#not_found',
  '/docs/reference/backend/errors#not_ready',
  '/docs/reference/backend/errors#quota_exceeded',
  '/docs/reference/backend/errors#rate_limited',
  '/docs/reference/backend/errors#reauthentication_required',
  '/docs/reference/backend/errors#unauthenticated',
  '/docs/reference/backend/errors#unavailable',
  '/docs/reference/backend/events#backend-events',
  '/docs/reference/backend/events#billing-events',
  '/docs/reference/backend/events#email-events',
  '/docs/reference/backend/hooks#definebackend-access-membertickets-enabled',
  '/docs/reference/backend/hooks#definebackend-auth-cansignin',
  '/docs/reference/backend/hooks#definebackend-auth-workspaces-cancreate',
  '/docs/reference/backend/hooks#definebackend-auth-workspaces-caninvite',
  '/docs/reference/backend/hooks#definebackend-billing-cangift',
  '/docs/reference/backend/hooks#definebackend-billing-checkoutdiscount',
  '/docs/reference/backend/hooks#definebackend-billing-resolveentity',
  '/docs/reference/backend/hooks#definebackend-email-inbound-onreply',
  '/docs/reference/backend/hooks#definebackend-email-inbound-onworkspacemail',
  '/docs/reference/backend/hooks#definebackend-hooks-billingevent',
  '/docs/reference/backend/hooks#definebackend-hooks-creditsexhausted',
  '/docs/reference/backend/hooks#definebackend-hooks-creditslow',
  '/docs/reference/backend/hooks#definebackend-hooks-emailevent',
  '/docs/reference/backend/hooks#definebackend-hooks-eventrecorded',
  '/docs/reference/backend/hooks#definebackend-hooks-jobended',
  '/docs/reference/backend/hooks#definebackend-hooks-memberadded',
  '/docs/reference/backend/hooks#definebackend-hooks-memberremoved',
  '/docs/reference/backend/hooks#definebackend-hooks-usercreated',
  '/docs/reference/backend/hooks#definebackend-hooks-userdeleted',
  '/docs/reference/backend/hooks#definebackend-hooks-workspacecreated',
  '/docs/reference/backend/hooks#definebackend-hooks-workspacedeleted',
  '/docs/reference/backend/hooks#storageacceptupload-check',
  '/docs/reference/backend/hooks#storageacceptupload-keep',
  '/docs/reference/backend/hooks#storageshareable-canshare',
  '/docs/reference/backend/hooks#storageshareable-ogimage',
  '/docs/reference/backend/hooks#storageshareable-onenable',
  '/docs/reference/backend/http-routes#in-the-nuxt-app',
  '/docs/reference/backend/http-routes#on-the-deployment',
  '/docs/reference/backend/limits#rate-limits',
  '/docs/reference/backend/limits#windows-and-lifetimes',
  '/docs/reference/capabilities#ai',
  '/docs/reference/capabilities#analytics',
  '/docs/reference/capabilities#auth',
  '/docs/reference/capabilities#billing',
  '/docs/reference/capabilities#data',
  '/docs/reference/capabilities#developer-tools',
  '/docs/reference/capabilities#email',
  '/docs/reference/capabilities#flags',
  '/docs/reference/capabilities#hosting',
  '/docs/reference/capabilities#jobs',
  '/docs/reference/capabilities#monitoring',
  '/docs/reference/capabilities#notifications',
  '/docs/reference/capabilities#protection',
  '/docs/reference/capabilities#states',
  '/docs/reference/capabilities#ui',
  '/docs/reference/cli#billing-reset',
  '/docs/reference/cli#billing-resync',
  '/docs/reference/cli#email-inbox',
  '/docs/reference/cli#open',
  '/docs/reference/cli/diagnostics#account-deletions',
  '/docs/reference/cli/diagnostics#admin-bootstrap',
  '/docs/reference/cli/diagnostics#agent-docs',
  '/docs/reference/cli/diagnostics#agent-files',
  '/docs/reference/cli/diagnostics#ai',
  '/docs/reference/cli/diagnostics#ai-gateway-budget',
  '/docs/reference/cli/diagnostics#ai-moderation-images',
  '/docs/reference/cli/diagnostics#ai-moderation-providers',
  '/docs/reference/cli/diagnostics#ai-spend-limit',
  '/docs/reference/cli/diagnostics#ai-stream-route',
  '/docs/reference/cli/diagnostics#analytics',
  '/docs/reference/cli/diagnostics#analytics-activation',
  '/docs/reference/cli/diagnostics#api-exports',
  '/docs/reference/cli/diagnostics#api-lock',
  '/docs/reference/cli/diagnostics#api-overrides',
  '/docs/reference/cli/diagnostics#auth',
  '/docs/reference/cli/diagnostics#auth-secret',
  '/docs/reference/cli/diagnostics#backend-file',
  '/docs/reference/cli/diagnostics#backend-site-url',
  '/docs/reference/cli/diagnostics#billing',
  '/docs/reference/cli/diagnostics#billing-access',
  '/docs/reference/cli/diagnostics#billing-adapter-ids',
  '/docs/reference/cli/diagnostics#billing-adapter-promotions',
  '/docs/reference/cli/diagnostics#billing-adapter-token',
  '/docs/reference/cli/diagnostics#billing-adapter-usage',
  '/docs/reference/cli/diagnostics#billing-catalog-drift',
  '/docs/reference/cli/diagnostics#billing-catalog-missing',
  '/docs/reference/cli/diagnostics#billing-catalog-production',
  '/docs/reference/cli/diagnostics#billing-checkout-links',
  '/docs/reference/cli/diagnostics#billing-credit-features',
  '/docs/reference/cli/diagnostics#billing-currency',
  '/docs/reference/cli/diagnostics#billing-customer-emails',
  '/docs/reference/cli/diagnostics#billing-customer-mapping',
  '/docs/reference/cli/diagnostics#billing-effects',
  '/docs/reference/cli/diagnostics#billing-feature-flags',
  '/docs/reference/cli/diagnostics#billing-feature-grace',
  '/docs/reference/cli/diagnostics#billing-gift-products',
  '/docs/reference/cli/diagnostics#billing-launch',
  '/docs/reference/cli/diagnostics#billing-meter-mirror',
  '/docs/reference/cli/diagnostics#billing-meter-usage',
  '/docs/reference/cli/diagnostics#billing-multiple-subscriptions',
  '/docs/reference/cli/diagnostics#billing-organization',
  '/docs/reference/cli/diagnostics#billing-plan-features',
  '/docs/reference/cli/diagnostics#billing-portal',
  '/docs/reference/cli/diagnostics#billing-promotion-limits',
  '/docs/reference/cli/diagnostics#billing-promotion-portal',
  '/docs/reference/cli/diagnostics#billing-proration',
  '/docs/reference/cli/diagnostics#billing-sweep-handle',
  '/docs/reference/cli/diagnostics#billing-trial-abuse',
  '/docs/reference/cli/diagnostics#billing-unreadable',
  '/docs/reference/cli/diagnostics#billing-webhook-enabled',
  '/docs/reference/cli/diagnostics#billing-webhook-events',
  '/docs/reference/cli/diagnostics#billing-webhook-route',
  '/docs/reference/cli/diagnostics#billing-webhook-secret',
  '/docs/reference/cli/diagnostics#bot-protection',
  '/docs/reference/cli/diagnostics#bundle-duplicates',
  '/docs/reference/cli/diagnostics#config-file',
  '/docs/reference/cli/diagnostics#consent-urls',
  '/docs/reference/cli/diagnostics#contact-bot-check',
  '/docs/reference/cli/diagnostics#convex-codegen',
  '/docs/reference/cli/diagnostics#convex-config',
  '/docs/reference/cli/diagnostics#data',
  '/docs/reference/cli/diagnostics#deployment-ai-gateway-api-key',
  '/docs/reference/cli/diagnostics#deployment-auth-secret',
  '/docs/reference/cli/diagnostics#deployment-backend-environment',
  '/docs/reference/cli/diagnostics#deployment-billing-access-token',
  '/docs/reference/cli/diagnostics#deployment-billing-webhook-secret',
  '/docs/reference/cli/diagnostics#deployment-content-safety-endpoint',
  '/docs/reference/cli/diagnostics#deployment-content-safety-key',
  '/docs/reference/cli/diagnostics#deployment-email-api-key',
  '/docs/reference/cli/diagnostics#deployment-email-dev-inbox',
  '/docs/reference/cli/diagnostics#deployment-email-from',
  '/docs/reference/cli/diagnostics#deployment-email-webhook-secret',
  '/docs/reference/cli/diagnostics#deployment-env',
  '/docs/reference/cli/diagnostics#deployment-monitoring-dsn',
  '/docs/reference/cli/diagnostics#deployment-protection-challenge-secret-key',
  '/docs/reference/cli/diagnostics#deployment-protection-proof-secret',
  '/docs/reference/cli/diagnostics#deployment-provenance-certificate',
  '/docs/reference/cli/diagnostics#deployment-provenance-private-key',
  '/docs/reference/cli/diagnostics#deployment-push-private-key',
  '/docs/reference/cli/diagnostics#deployment-push-public-key',
  '/docs/reference/cli/diagnostics#deployment-second-opinion-key',
  '/docs/reference/cli/diagnostics#deployment-site-url',
  '/docs/reference/cli/diagnostics#dev-script',
  '/docs/reference/cli/diagnostics#email',
  '/docs/reference/cli/diagnostics#email-flows',
  '/docs/reference/cli/diagnostics#email-key-permission',
  '/docs/reference/cli/diagnostics#email-marketing-from',
  '/docs/reference/cli/diagnostics#email-postal-address',
  '/docs/reference/cli/diagnostics#email-quota',
  '/docs/reference/cli/diagnostics#email-region',
  '/docs/reference/cli/diagnostics#email-reputation',
  '/docs/reference/cli/diagnostics#email-sender-domain',
  '/docs/reference/cli/diagnostics#email-topics',
  '/docs/reference/cli/diagnostics#email-transport',
  '/docs/reference/cli/diagnostics#email-webhook-enabled',
  '/docs/reference/cli/diagnostics#email-webhook-events',
  '/docs/reference/cli/diagnostics#email-webhook-route',
  '/docs/reference/cli/diagnostics#email-webhook-secret',
  '/docs/reference/cli/diagnostics#env-defaults',
  '/docs/reference/cli/diagnostics#env-example',
  '/docs/reference/cli/diagnostics#function-contract',
  '/docs/reference/cli/diagnostics#hosting',
  '/docs/reference/cli/diagnostics#installable',
  '/docs/reference/cli/diagnostics#legal-details',
  '/docs/reference/cli/diagnostics#managed-files',
  '/docs/reference/cli/diagnostics#monitoring',
  '/docs/reference/cli/diagnostics#monitoring-app',
  '/docs/reference/cli/diagnostics#monitoring-backend-exceptions',
  '/docs/reference/cli/diagnostics#monitoring-health',
  '/docs/reference/cli/diagnostics#monitoring-source-maps',
  '/docs/reference/cli/diagnostics#monitoring-uptime',
  '/docs/reference/cli/diagnostics#monitoring-usage-alerts',
  '/docs/reference/cli/diagnostics#name-collisions',
  '/docs/reference/cli/diagnostics#notifications',
  '/docs/reference/cli/diagnostics#page-paths',
  '/docs/reference/cli/diagnostics#protection',
  '/docs/reference/cli/diagnostics#protection-challenge-keys',
  '/docs/reference/cli/diagnostics#protection-guest-jobs',
  '/docs/reference/cli/diagnostics#protection-proof',
  '/docs/reference/cli/diagnostics#site-auth-proxy',
  '/docs/reference/cli/diagnostics#site-backend-url',
  '/docs/reference/cli/diagnostics#site-csp',
  '/docs/reference/cli/diagnostics#site-gated-page',
  '/docs/reference/cli/diagnostics#site-https',
  '/docs/reference/cli/diagnostics#site-url',
  '/docs/reference/cli/diagnostics#site-url-origin',
  '/docs/reference/cli/diagnostics#storage-bucket',
  '/docs/reference/cli/diagnostics#stream-imports',
  '/docs/reference/cli/diagnostics#the-report',
  '/docs/reference/cli/diagnostics#waitlist-bot-check',
  '/docs/reference/components#by-family',
  '/docs/reference/components#the-packages-components',
  '/docs/reference/components/account#accountdata',
  '/docs/reference/components/account#activationchecklist',
  '/docs/reference/components/account#authform',
  '/docs/reference/components/account#connectapp',
  '/docs/reference/components/account#connectedapps',
  '/docs/reference/components/account#consentprompt',
  '/docs/reference/components/account#howdidyouhear',
  '/docs/reference/components/account#onboardingflow',
  '/docs/reference/components/account#profilesettings',
  '/docs/reference/components/account#reauthenticatedialog',
  '/docs/reference/components/account#securitysettings',
  '/docs/reference/components/account#waitlistform',
  '/docs/reference/components/billing#billingcheckoutlink',
  '/docs/reference/components/billing#billinghistory',
  '/docs/reference/components/billing#billingportallink',
  '/docs/reference/components/billing#cancelflow',
  '/docs/reference/components/billing#giftform',
  '/docs/reference/components/billing#giftlist',
  '/docs/reference/components/billing#pricingtable',
  '/docs/reference/components/billing#referralcard',
  '/docs/reference/components/billing#upgradeprompt',
  '/docs/reference/components/billing#usagehistory',
  '/docs/reference/components/billing#withdrawalbutton',
  '/docs/reference/components/legal#legalcontactpoints',
  '/docs/reference/components/legal#legaldetail',
  '/docs/reference/components/legal#legalmoderation',
  '/docs/reference/components/legal#legalprocessors',
  '/docs/reference/components/legal#legalstorage',
  '/docs/reference/components/legal#legalversion',
  '/docs/reference/components/shell#accessdenied',
  '/docs/reference/components/shell#ailabel',
  '/docs/reference/components/shell#appshell',
  '/docs/reference/components/shell#backendnotices',
  '/docs/reference/components/shell#connectionstatus',
  '/docs/reference/components/shell#contactform',
  '/docs/reference/components/shell#gate',
  '/docs/reference/components/shell#notificationinbox',
  '/docs/reference/components/shell#uploadfield',
  '/docs/reference/components/theme-tokens#families',
  '/docs/reference/components/theme-tokens#shared-tokens',
  '/docs/reference/components/workspaces#acceptinvitation',
  '/docs/reference/components/workspaces#adminusers',
  '/docs/reference/components/workspaces#adminworkspaces',
  '/docs/reference/components/workspaces#apikeysettings',
  '/docs/reference/components/workspaces#auditlog',
  '/docs/reference/components/workspaces#joinworkspace',
  '/docs/reference/components/workspaces#webhooksettings',
  '/docs/reference/components/workspaces#workspacesettings',
  '/docs/reference/configuration/app-config#keys',
  '/docs/reference/configuration/catalogs#catalog',
  '/docs/reference/configuration/catalogs#catalogcreditgrant',
  '/docs/reference/configuration/catalogs#catalogcustomfield',
  '/docs/reference/configuration/catalogs#catalogfeature',
  '/docs/reference/configuration/catalogs#catalogmeter',
  '/docs/reference/configuration/catalogs#catalogpack',
  '/docs/reference/configuration/catalogs#catalogplan',
  '/docs/reference/configuration/catalogs#catalogquota',
  '/docs/reference/configuration/catalogs#catalogtrial',
  '/docs/reference/configuration/catalogs#catalogusageprice',
  '/docs/reference/configuration/catalogs#the-generated-map',
  '/docs/reference/configuration/environment-variables#app-variables',
  '/docs/reference/configuration/environment-variables#the-registry',
  '/docs/reference/configuration/labels#groups',
  '/docs/reference/entrypoints#exports-map',
  '/docs/reference/nuxt/composables#at-a-glance',
  '/docs/reference/nuxt/composables#headless-composables',
  '/docs/reference/nuxt/conventions#which-state-fields-each-returns',
  '/docs/ship/compliance/personal-data#access',
  '/docs/ship/compliance/personal-data#agents',
  '/docs/ship/compliance/personal-data#ai-records',
  '/docs/ship/compliance/personal-data#aicosts',
  '/docs/ship/compliance/personal-data#aidocuments',
  '/docs/ship/compliance/personal-data#aiflags',
  '/docs/ship/compliance/personal-data#aiprovenance',
  '/docs/ship/compliance/personal-data#airequests',
  '/docs/ship/compliance/personal-data#aithreads',
  '/docs/ship/compliance/personal-data#analytics-records',
  '/docs/ship/compliance/personal-data#announcements',
  '/docs/ship/compliance/personal-data#apikeys',
  '/docs/ship/compliance/personal-data#apireplies',
  '/docs/ship/compliance/personal-data#audit',
  '/docs/ship/compliance/personal-data#auth',
  '/docs/ship/compliance/personal-data#auth-records',
  '/docs/ship/compliance/personal-data#billing',
  '/docs/ship/compliance/personal-data#billing-records',
  '/docs/ship/compliance/personal-data#billingcustomer',
  '/docs/ship/compliance/personal-data#billingproofs',
  '/docs/ship/compliance/personal-data#consents',
  '/docs/ship/compliance/personal-data#data-records',
  '/docs/ship/compliance/personal-data#deletions',
  '/docs/ship/compliance/personal-data#email',
  '/docs/ship/compliance/personal-data#email-records',
  '/docs/ship/compliance/personal-data#emailcontact',
  '/docs/ship/compliance/personal-data#emailpreferences',
  '/docs/ship/compliance/personal-data#emailrecords',
  '/docs/ship/compliance/personal-data#emailsequences',
  '/docs/ship/compliance/personal-data#erasures',
  '/docs/ship/compliance/personal-data#exports',
  '/docs/ship/compliance/personal-data#files',
  '/docs/ship/compliance/personal-data#flags',
  '/docs/ship/compliance/personal-data#flags-records',
  '/docs/ship/compliance/personal-data#funnel',
  '/docs/ship/compliance/personal-data#gifts',
  '/docs/ship/compliance/personal-data#inbound',
  '/docs/ship/compliance/personal-data#jobs',
  '/docs/ship/compliance/personal-data#knowndevices',
  '/docs/ship/compliance/personal-data#lifecycle',
  '/docs/ship/compliance/personal-data#monitoring-records',
  '/docs/ship/compliance/personal-data#monitoringuser',
  '/docs/ship/compliance/personal-data#notifications',
  '/docs/ship/compliance/personal-data#notifications-records',
  '/docs/ship/compliance/personal-data#pushsubscriptions',
  '/docs/ship/compliance/personal-data#ratelimits',
  '/docs/ship/compliance/personal-data#referrals',
  '/docs/ship/compliance/personal-data#reports',
  '/docs/ship/compliance/personal-data#suppressions',
  '/docs/ship/compliance/personal-data#waitlistdeclines',
  '/docs/ship/compliance/personal-data#webhooks',
  '/docs/ship/compliance/personal-data#welcomecredits',
  '/docs/ship/compliance/personal-data#what-holds-nothing-of-a-person',
  '/docs/ship/compliance/personal-data#what-the-backend-keeps-of-a-person',
  '/docs/ship/compliance/personal-data#workspaces',
  '/docs/ship/compliance/privacy#cookies-and-browser-storage',
  '/docs/ship/compliance/privacy#name-your-legal-bases',
  '/docs/ship/compliance/privacy#who-processes-it',
  '/docs/ship/security/guarantees#what-is-guaranteed',
  '/docs/start/agents#skills',
  '/docs/start/agents/docs-for-agents#tools',
]
// /generated:generated-sections

/** Where the `doctor` findings are documented, one anchor per id. */
const DIAGNOSTICS_PAGE = '/docs/reference/cli/diagnostics'

// generated:finding-ids (pnpm docs:lookups, from src/diagnostics/findings/index.ts)
/**
 * The ids of the findings registry (src/diagnostics/findings/), in report order,
 * written here by `pnpm docs:lookups` because this file imports nothing.
 */
export const FINDING_IDS = [
  'auth-secret',
  'site-url',
  'deployment-auth-secret',
  'deployment-site-url',
  'site-url-origin',
  'site-gated-page',
  'site-auth-proxy',
  'consent-urls',
  'legal-details',
  'admin-bootstrap',
  'account-deletions',
  'page-paths',
  'backend-site-url',
  'deployment-env',
  'deployment-backend-environment',
  'storage-bucket',
  'env-defaults',
  'convex-codegen',
  'backend-file',
  'config-file',
  'managed-files',
  'stream-imports',
  'api-lock',
  'api-overrides',
  'api-exports',
  'dev-script',
  'convex-config',
  'function-contract',
  'agent-files',
  'env-example',
  'name-collisions',
  'bundle-duplicates',
  'billing-access',
  'billing-webhook-secret',
  'deployment-billing-access-token',
  'deployment-billing-webhook-secret',
  'billing-webhook-route',
  'billing-webhook-enabled',
  'billing-webhook-events',
  'billing-meter-usage',
  'billing-meter-mirror',
  'billing-effects',
  'billing-unreadable',
  'billing-sweep-handle',
  'billing-organization',
  'billing-customer-mapping',
  'billing-multiple-subscriptions',
  'billing-proration',
  'billing-feature-grace',
  'billing-trial-abuse',
  'billing-portal',
  'billing-customer-emails',
  'billing-checkout-links',
  'billing-currency',
  'billing-plan-features',
  'billing-catalog-drift',
  'billing-credit-features',
  'billing-catalog-missing',
  'billing-gift-products',
  'billing-feature-flags',
  'billing-promotion-limits',
  'billing-promotion-portal',
  'billing-adapter-ids',
  'billing-adapter-token',
  'billing-adapter-promotions',
  'billing-adapter-usage',
  'billing-catalog-production',
  'billing-launch',
  'email-transport',
  'email-webhook-secret',
  'deployment-email-api-key',
  'deployment-email-from',
  'deployment-email-webhook-secret',
  'email-webhook-route',
  'deployment-email-dev-inbox',
  'email-sender-domain',
  'email-reputation',
  'email-quota',
  'email-key-permission',
  'email-topics',
  'email-flows',
  'email-webhook-events',
  'email-webhook-enabled',
  'email-postal-address',
  'email-marketing-from',
  'email-region',
  'deployment-push-public-key',
  'deployment-push-private-key',
  'installable',
  'ai-stream-route',
  'ai-spend-limit',
  'ai-gateway-budget',
  'ai-moderation-images',
  'ai-moderation-providers',
  'deployment-content-safety-endpoint',
  'deployment-content-safety-key',
  'deployment-second-opinion-key',
  'deployment-ai-gateway-api-key',
  'deployment-provenance-private-key',
  'deployment-provenance-certificate',
  'bot-protection',
  'protection-proof',
  'protection-challenge-keys',
  'waitlist-bot-check',
  'contact-bot-check',
  'protection-guest-jobs',
  'deployment-protection-proof-secret',
  'deployment-protection-challenge-secret-key',
  'deployment-monitoring-dsn',
  'monitoring-app',
  'monitoring-source-maps',
  'monitoring-backend-exceptions',
  'monitoring-health',
  'monitoring-uptime',
  'monitoring-usage-alerts',
  'analytics-activation',
  'site-https',
  'site-csp',
  'site-backend-url',
  'agent-docs',
] as const
// /generated:finding-ids

/**
 * Links the CLI, DevTools and thrown errors print: `/d/<finding-id>` and
 * `/e/<error-code>`. Each lands on its own entry; an unknown one on the
 * page that lists them.
 */
export const DOCS_SHORT_LINKS: Array<{ from: string, to: string }> = [
  ...FINDING_IDS.map(id => ({ from: `/d/${id}`, to: `${DIAGNOSTICS_PAGE}#${id}` })),
  { from: '/d/**', to: DIAGNOSTICS_PAGE },
  ...ERROR_CODES.map(code => ({ from: `/e/${code}`, to: `${ERRORS_PAGE}#${code}` })),
  { from: '/e/**', to: ERRORS_PAGE },
]

/** A route's Markdown twins: what an agent fetches instead of the HTML. */
const twins = (route: string): [string, string] => [`${route}.md`, `/raw${route}.md`]

/** Where a redirect sends a request, and with which status. */
interface DocsRedirectTarget { to: string, statusCode: 301 | 302 }

/** Every redirect, alias and short link, for the HTML route and both twins (a twin drops the anchor, which means nothing in raw Markdown). */
function docsRedirects(): { pages: Record<string, DocsRedirectTarget>, twins: Record<string, DocsRedirectTarget> } {
  const pages: Record<string, DocsRedirectTarget> = {}
  const twinTargets: Record<string, DocsRedirectTarget> = {}
  const add = (from: string, to: string, statusCode: 301 | 302) => {
    pages[from] = { to, statusCode }
    const page = to.split('#')[0]!
    const [md, raw] = twins(from)
    const [mdTo, rawTo] = twins(page)
    twinTargets[md] = { to: mdTo, statusCode }
    twinTargets[raw] = { to: rawTo, statusCode }
  }
  for (const { from, to } of DOCS_REDIRECTS) add(from, to, 301)
  for (const [from, to] of Object.entries(DOCS_ALIASES)) add(from, to, 302)
  for (const { from, to } of DOCS_SHORT_LINKS) pages[from] = { to, statusCode: 302 }
  return { pages, twins: twinTargets }
}

/**
 * Every redirect, alias and short link of an HTML route, each straight to
 * its target, answered on the server alone (server/middleware/docs-redirects.ts).
 * As route rules, Nuxt would compile the table into every page's
 * JavaScript, and the browser has no use for it: the docs link only to
 * live routes, so only a request from outside names an old one.
 */
export function docsPageRedirects(): Record<string, DocsRedirectTarget> {
  return docsRedirects().pages
}

/**
 * Both Markdown twins' redirects (`<from>.md`, `/raw<from>.md`), each
 * straight to the target's twin: what an agent fetches, answered on the
 * server alone (server/middleware/docs-redirects.ts), as the HTML routes'
 * are.
 */
export function docsTwinRedirects(): Record<string, DocsRedirectTarget> {
  return docsRedirects().twins
}

let table: Record<string, DocsRedirectTarget> | undefined

/** Where the site ran the playground, sign-in page included, before it became an app people run themselves: 0.8.0 and older link there. */
const PUBLIC_DEMO = /^\/(?:playground(?:\/.*)?|login)$/

/** A text's halves, before and after the first `mark` in it; the second is empty without one. */
function splitAt(text: string, mark: string): [string, string] {
  const at = text.indexOf(mark)
  return at === -1 ? [text, ''] : [text.slice(0, at), text.slice(at + 1)]
}

/**
 * Where a request for an old route or twin goes (`url`: its path, with or
 * without a slash at its end, and query): its target, with the request's
 * whole query before the target's fragment. `undefined` for a live route.
 */
export function docsRedirect(url: string): DocsRedirectTarget | undefined {
  table ??= { ...docsPageRedirects(), ...docsTwinRedirects() }
  const [asked, query] = splitAt(url, '?')
  const path = asked.replace(/\/$/, '')
  // A short link to an id that is gone, or to none, lands on the page that lists them: the `/d/**` and `/e/**` rows.
  const redirect = table[path] ?? table[path.replace(/^\/([de])(?:\/[^/.]+)?$/, '/$1/**')]
    ?? (PUBLIC_DEMO.test(path) ? { to: '/docs/start/playground', statusCode: 302 } : undefined)
  if (!redirect || !query) return redirect
  const [to, fragment] = splitAt(redirect.to, '#')
  return { ...redirect, to: `${to}?${query}${fragment ? `#${fragment}` : ''}` }
}
