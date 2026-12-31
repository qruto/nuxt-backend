import type { Rename } from '../index'
import { KNOWN_ABUSE_LIST } from './sections'

/** The known-abuse match, which is the app's own now. */
export const KNOWN_ABUSE_RENAMES: readonly Rename[] = [
  { release: '0.9.0', kind: 'env', from: 'KNOWN_ABUSE_KEY', to: null, change: 'removed', section: KNOWN_ABUSE_LIST, note: 'name your provider\'s keys in `env`', scope: ['.env', '.env.*', '.github/workflows/*.yml'], match: '\\bKNOWN_ABUSE_KEY\\b' },
  { release: '0.9.0', kind: 'cli', from: 'deployment-known-abuse-key', to: null, change: 'removed', section: KNOWN_ABUSE_LIST, note: 'the doctor finding about `KNOWN_ABUSE_KEY`', scope: ['package.json', '.github/workflows/*.yml'], match: '\\bdeployment-known-abuse-key\\b' },
  { release: '0.9.0', kind: 'option', from: 'knownAbuse: { provider: \'arachnid-shield\' }', to: 'knownAbuse with a match of your own', change: 'removed', section: KNOWN_ABUSE_LIST, note: 'pass `{ kind: \'known-abuse\', id, env, match }`; `KNOWN_ABUSE_KEY` is read by nothing', scope: ['backend/**/*.ts', 'convex/**/*.ts'], match: 'arachnid-shield' },
]
