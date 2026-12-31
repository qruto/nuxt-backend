import type { Rename } from '../index'
import { KNOWN_ABUSE_LIST } from './sections'

/** The known-abuse match, which is the app's own now. */
export const AI_RENAMES: readonly Rename[] = [
  { release: '0.9.0', kind: 'option', from: 'knownAbuse: { provider: \'arachnid-shield\' }', to: 'knownAbuse with a match of your own', change: 'removed', section: KNOWN_ABUSE_LIST, note: 'pass `{ kind: \'known-abuse\', id, env, match }`; `KNOWN_ABUSE_KEY` is read by nothing', scope: ['backend/**/*.ts', 'convex/**/*.ts'], match: 'arachnid-shield' },
]
