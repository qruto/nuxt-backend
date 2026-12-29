import type { Rename } from '../index'
import { CHEAPER_WAITS, PACK_WITHDRAWAL, STRIPE_CATALOG } from './sections'

/** Where an app can sell a pack or read its withdrawal: its pages and its backend. */
const ANYWHERE = ['app/**/*.{vue,ts}', '{app,error}.vue', 'components/**/*.vue', 'pages/**/*.vue', 'composables/**/*.ts', 'layouts/**/*.vue', 'backend/**/*.ts', 'convex/**/*.ts']

/** What a credit pack's buyer agrees to from 0.8.0 on: they keep their 14 days for the credits they don't use, unless the pack is digital content. */
export const PACK_WITHDRAWAL_RENAMES: readonly Rename[] = [
  { release: '0.8.0', kind: 'export', from: 'DIGITAL_CONSENT', to: 'DIGITAL_CONSENT', change: 'reshaped', section: PACK_WITHDRAWAL, note: 'its text, which `digitalConsent: true` records, now keeps the right to withdraw for unused credits: show that text beside a checkout of your own. For digital content, such as an e-book, use `DIGITAL_CONTENT_CONSENT` with `digitalConsent: \'content\'`', scope: ANYWHERE, match: '\\bDIGITAL_CONSENT\\b|\\bdigitalConsent:\\s*true\\b' },
  { release: '0.8.0', kind: 'function', from: 'api.backend.getWithdrawal', to: 'api.backend.getWithdrawal', change: 'reshaped', section: PACK_WITHDRAWAL, note: 'it answers `periods`, a list of plans and packs (`kind`), in place of `period`', scope: ANYWHERE, match: '\\bgetWithdrawal\\b' },
]

/** What `billing sync` writes at Stripe from 0.8.0 on: every currency the catalog prices, its promotions and its tax treatment. */
export const STRIPE_CATALOG_RENAMES: readonly Rename[] = [
  { release: '0.8.0', kind: 'cli', from: 'npx nuxt-backend billing sync', to: 'npx nuxt-backend billing sync', change: 'reshaped', section: STRIPE_CATALOG, note: 'on Stripe it also writes each currency the catalog prices, its promotions and `taxBehavior`: run it before the deploy, and turn off a promotion code made by hand first' },
]

/** When a switch to a cheaper price happens from 0.8.0 on: at the end of the period paid for. */
export const PLAN_CHANGE_RENAMES: readonly Rename[] = [
  { release: '0.8.0', kind: 'function', from: 'changeOf({ plan, interval })', to: 'changeOf({ plan, interval, amount, currency })', change: 'reshaped', section: CHEAPER_WAITS, note: 'a cheaper price waits for the end of the period paid for (`rule: \'cheaper\'`): without the price\'s `amount` and `currency` it reads as a switch made now', scope: ANYWHERE, match: '\\bchangeOf\\(' },
]
