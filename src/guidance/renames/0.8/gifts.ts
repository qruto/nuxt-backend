import type { Rename } from '../index'
import { GIFT_CLAIM } from './sections'

/** Where an app receives a gift with code of its own: its pages and composables. */
const PAGES = ['app/**/*.{vue,ts}', '{app,error}.vue', 'components/**/*.vue', 'pages/**/*.vue', 'composables/**/*.ts', 'layouts/**/*.vue']

/** What 0.8.0 took out of a gift's claim: every option and answer about a checkout, which no claim opens. */
export const GIFT_CLAIM_RENAMES: readonly Rename[] = [
  { release: '0.8.0', kind: 'composable', from: 'useGifts().claim(giftId, { successUrl, redirect })', to: 'useGifts().claim(giftId)', change: 'reshaped', section: GIFT_CLAIM, note: 'delete both options, which did nothing (`workspaceId` stays), and any test of the answer: it resolves with nothing once the gift is received, and rejects when it is refused', scope: PAGES, match: '\\buseGifts\\(' },
  { release: '0.8.0', kind: 'composable', from: 'useGiftList().claim(giftId)', to: 'useGiftList().claim(giftId)', change: 'reshaped', section: GIFT_CLAIM, note: 'it resolves `true` when the gift was received and `false` when not, where 0.7 gave `\'claimed\'` and `null`; `\'opened\'` never came', scope: PAGES, match: '\\buseGiftList\\(' },
  { release: '0.8.0', kind: 'export', from: 'GiftClaimOutcome', to: null, change: 'removed', section: GIFT_CLAIM, note: '`useGiftList().claim()` resolves a boolean', scope: PAGES, match: '\\bGiftClaimOutcome\\b' },
  { release: '0.8.0', kind: 'function', from: 'api.backend.claimGift', to: 'api.backend.claimGift', change: 'reshaped', section: GIFT_CLAIM, note: 'it refuses `successUrl` and answers `null`, where 0.7 answered `{ url: null }`', scope: [...PAGES, 'backend/**/*.ts', 'convex/**/*.ts'], match: '\\bclaimGift\\b' },
  { release: '0.8.0', kind: 'label', from: 'backend.gift.claimOpened', to: null, change: 'removed', section: GIFT_CLAIM, note: 'nothing showed it: delete your wording or translation of it', scope: ['app.config.ts', 'app/app.config.ts', 'i18n/**/*.{json,ts}'], match: '\\bclaimOpened\\b' },
]
