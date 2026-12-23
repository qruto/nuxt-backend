import type { Rename } from '../index'
import { SAFETY_CHECKS } from './sections'

/** 0.7.0's safety fixes: no name changes, but each can refuse or answer where 0.6 did not. */
export const SAFETY_RENAMES: readonly Rename[] = [
  { release: '0.7.0', kind: 'option', from: 'spendLimit', to: 'spendLimit', change: 'reshaped', section: SAFETY_CHECKS, note: 'an override of `pause_ai` that says off no longer switches the daily limit off for good: it holds until the UTC day the limit tripped ends', scope: ['backend/**/*.ts', 'convex/**/*.ts'], match: '\\bspendLimit\\b' },
  { release: '0.7.0', kind: 'function', from: 'unsubscribeByLink', to: 'unsubscribeByLink', change: 'reshaped', section: SAFETY_CHECKS, note: 'rejects with `rate_limited` past 20 unsubscribes a minute by one contact\'s links, where 0.6 answered `true` and changed nothing', scope: ['app/**/*.{vue,ts}', 'components/**/*.vue', 'pages/**/*.vue', 'composables/**/*.ts', 'layouts/**/*.vue', 'server/**/*.ts', 'shared/**/*.ts'], match: '\\bunsubscribeByLink\\b' },
  { release: '0.7.0', kind: 'option', from: 'onWorkspaceMail', to: 'onWorkspaceMail', change: 'reshaped', section: SAFETY_CHECKS, note: '`message.authentication` holds the provider\'s SPF, DKIM and DMARC results, `null` without any: only `dmarc: \'pass\'` proves the sender', scope: ['backend/**/*.ts', 'convex/**/*.ts'], match: '\\bonWorkspaceMail\\b' },
]
