import type { Rename } from '../index'
import { SPEND_NOTES } from './sections'

/** What 0.8.0 changed in the options of a spend and a refund of credits. */
export const SPEND_RENAMES: readonly Rename[] = [
  { release: '0.8.0', kind: 'option', from: 'spendCredits({ metadata, timestamp })', to: 'spendCredits({ metadata, timestamp }), kept in the usage history', change: 'reshaped', section: SPEND_NOTES, note: 'both are kept and shown, where 0.7 dropped them: check that the notes hold nothing a member of the workspace must not read, and that no text is over 500 characters', scope: ['backend/**/*.ts', 'convex/**/*.ts'], match: '\\b(?:spendCredits|settleSpend)\\(' },
  { release: '0.8.0', kind: 'option', from: 'spendCredits({ name })', to: 'spendCredits({ meter })', change: 'reshaped', section: SPEND_NOTES, note: 'a spend that names no `meter` (nor `meterId`) throws, where 0.7 charged and recorded nothing', scope: ['backend/**/*.ts', 'convex/**/*.ts'], match: '\\b(?:spendCredits|reserveCredits)\\(' },
  { release: '0.8.0', kind: 'option', from: 'refundCredits({ metadata })', to: null, change: 'removed', section: SPEND_NOTES, note: 'it was never stored: delete it', scope: ['backend/**/*.ts', 'convex/**/*.ts'], match: '\\brefundCredits\\(' },
]
