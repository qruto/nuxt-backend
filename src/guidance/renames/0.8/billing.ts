import type { Rename } from '../index'
import { PACK_WITHDRAWAL } from './sections'

/** Where an app can sell a pack or read its withdrawal: its pages and its backend. */
const ANYWHERE = ['app/**/*.{vue,ts}', '{app,error}.vue', 'components/**/*.vue', 'pages/**/*.vue', 'composables/**/*.ts', 'layouts/**/*.vue', 'backend/**/*.ts', 'convex/**/*.ts']

/** What a credit pack's buyer agrees to from 0.8.0 on: they keep their 14 days for the credits they don't use, unless the pack is digital content. */
export const PACK_WITHDRAWAL_RENAMES: readonly Rename[] = [
  { release: '0.8.0', kind: 'export', from: 'DIGITAL_CONSENT', to: 'DIGITAL_CONSENT', change: 'reshaped', section: PACK_WITHDRAWAL, note: 'its text, which `digitalConsent: true` records, now keeps the right to withdraw for unused credits: show that text beside a checkout of your own. For digital content, such as an e-book, use `DIGITAL_CONTENT_CONSENT` with `digitalConsent: \'content\'`', scope: ANYWHERE, match: '\\bDIGITAL_CONSENT\\b|\\bdigitalConsent:\\s*true\\b' },
  { release: '0.8.0', kind: 'function', from: 'api.backend.getWithdrawal', to: 'api.backend.getWithdrawal', change: 'reshaped', section: PACK_WITHDRAWAL, note: 'it answers `periods`, a list of plans and packs (`kind`), in place of `period`', scope: ANYWHERE, match: '\\bgetWithdrawal\\b' },
]
