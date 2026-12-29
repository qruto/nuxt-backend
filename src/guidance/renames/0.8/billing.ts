import type { Rename } from '../index'
import { CHEAPER_WAITS, CUSTOMER_ADDRESS, KEY_MODE, PACK_WITHDRAWAL, PLAN_WITHDRAWAL, PORTAL_TAB, STRIPE_CATALOG } from './sections'

/** Where an app can sell a pack or read its withdrawal: its pages and its backend. */
const ANYWHERE = ['app/**/*.{vue,ts}', '{app,error}.vue', 'components/**/*.vue', 'pages/**/*.vue', 'composables/**/*.ts', 'layouts/**/*.vue', 'backend/**/*.ts', 'convex/**/*.ts']

/** Withdrawals from 0.8.0 on: a credit pack's buyer keeps their 14 days for the credits they don't use, unless the pack is digital content, and a withdrawn plan's credits all leave with it. */
export const WITHDRAWAL_RENAMES: readonly Rename[] = [
  { release: '0.8.0', kind: 'export', from: 'DIGITAL_CONSENT', to: 'DIGITAL_CONSENT', change: 'reshaped', section: PACK_WITHDRAWAL, note: 'its text, which `digitalConsent: true` records, now keeps the right to withdraw for unused credits: show that text beside a checkout of your own. For digital content, such as an e-book, use `DIGITAL_CONTENT_CONSENT` with `digitalConsent: \'content\'`', scope: ANYWHERE, match: '\\bDIGITAL_CONSENT\\b|\\bdigitalConsent:\\s*true\\b' },
  { release: '0.8.0', kind: 'function', from: 'api.backend.getWithdrawal', to: 'api.backend.getWithdrawal', change: 'reshaped', section: PACK_WITHDRAWAL, note: 'it answers `periods`, a list of plans and packs (`kind`), in place of `period`', scope: ANYWHERE, match: '\\bgetWithdrawal\\b' },
  { release: '0.8.0', kind: 'option', from: 'lifecycle: { withdrawal: true }', to: 'lifecycle: { withdrawal: { notify: \'billing@panels.example\' } }', change: 'reshaped', section: PLAN_WITHDRAWAL, note: '`true` still works and tells nobody: `notify` names the addresses emailed about each plan you owe a refund for. Either way, a withdrawn plan\'s rollover credits now leave with it' },
]

/** What 0.8.0 refuses in billing that 0.7 took: a key of the provider's other mode, and an address nobody confirmed. */
export const BILLING_KEY_RENAMES: readonly Rename[] = [
  { release: '0.8.0', kind: 'component', from: '<BillingPortalLink>', to: ':redirect="false"', change: 'reshaped', section: PORTAL_TAB, note: 'only to keep opening the portal in a new tab: it opens in the same one now', scope: ANYWHERE, match: '<BillingPortalLink\\b(?![^>]*\\bredirect\\b)|\\buseBillingPortalLink\\(' },
  { release: '0.8.0', kind: 'option', from: 'prefill.email', to: 'the account\'s confirmed address', change: 'reshaped', section: CUSTOMER_ADDRESS, note: 'on Dodo and Creem, which find a customer by the address: the checkout starts with the account\'s own, and `prefill.email` is not sent. Polar and Stripe take it as before' },
  { release: '0.8.0', kind: 'env', from: 'BILLING_ACCESS_TOKEN', to: 'BILLING_ACCESS_TOKEN of the mode billed', change: 'reshaped', section: KEY_MODE, note: 'on Stripe and Creem: a live key is refused unless `BACKEND_ENVIRONMENT` is `production`, and a test key is refused where it is', scope: ['.env', '.env.local', '.env.production', '.github/workflows/*.yml'], match: 'BILLING_ACCESS_TOKEN' },
]

/** What `billing sync` writes at Stripe from 0.8.0 on: every currency the catalog prices, its promotions and its tax treatment. */
export const STRIPE_CATALOG_RENAMES: readonly Rename[] = [
  { release: '0.8.0', kind: 'cli', from: 'npx nuxt-backend billing sync', to: 'npx nuxt-backend billing sync', change: 'reshaped', section: STRIPE_CATALOG, note: 'on Stripe it also writes each currency the catalog prices, its promotions and `taxBehavior`: run it before the deploy, and turn off a promotion code made by hand first' },
]

/** When a switch to a cheaper price happens from 0.8.0 on: at the end of the period paid for. */
export const PLAN_CHANGE_RENAMES: readonly Rename[] = [
  { release: '0.8.0', kind: 'function', from: 'changePlan(price, { proration })', to: 'changePlan(price)', change: 'reshaped', section: CHEAPER_WAITS, note: '`proration` is refused: a dearer price settles the difference at once, as it did with any value a page could send. A cheaper price made at once is now a `pendingChange`, on every provider: on Creem, which keeps none, the backend keeps it, and a change from yearly to monthly works there too', scope: ANYWHERE, match: '\\bchangePlan\\(' },
  { release: '0.8.0', kind: 'option', from: 'proration: \'next_period\'', to: 'atPeriodEnd: true', change: 'renamed', section: CHEAPER_WAITS, note: 'of `backend.billing.changePlan`, in server code only. The other values did nothing: delete them', scope: ['backend/**/*.ts', 'convex/**/*.ts'], match: '\\bproration:' },
  { release: '0.8.0', kind: 'export', from: 'Proration', to: null, change: 'removed', section: CHEAPER_WAITS, note: 'the type, from `nuxt-backend/billing`: its one value that did something is `atPeriodEnd: true`', scope: ['backend/**/*.ts', 'convex/**/*.ts'], match: '\\bProration\\b' },
  { release: '0.8.0', kind: 'function', from: 'changeOf({ plan, interval })', to: 'changeOf({ plan, interval, amount, currency })', change: 'reshaped', section: CHEAPER_WAITS, note: 'a cheaper price waits for the end of the period paid for (`rule: \'cheaper\'`): without the price\'s `amount` and `currency` it reads as a switch made now', scope: ANYWHERE, match: '\\bchangeOf\\(' },
]
