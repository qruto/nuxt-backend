import type { Rename } from '../index'
import { LAST_OF_0_6, PRODUCTION_FLAG } from './sections'

/** The deployment a command without `--prod` writes from 0.8.0 on: a dev one alone, whatever the env selects. */
export const TARGET_RENAMES: readonly Rename[] = [
  { release: '0.8.0', kind: 'cli', from: 'CONVEX_DEPLOYMENT=prod:…', to: '--prod --yes', change: 'reshaped', section: PRODUCTION_FLAG, note: 'without `--prod` a command that writes is refused, with exit code `2`, on anything but a dev deployment: `CONVEX_DEPLOYMENT` has to say `dev:<name>`, and a self-hosted dev backend `BACKEND_ENVIRONMENT=development`', scope: ['package.json', '.github/workflows/*.yml', 'scripts/**'], match: 'CONVEX_DEPLOYMENT=[\'"]?prod:' },
]

/** Where a script reads what the CLI answers. */
const SCRIPTS = ['package.json', '.github/workflows/*.yml', 'scripts/**']
/** Where an app reads a `Gift`. */
const GIFT_READERS = ['backend/**/*.ts', 'convex/**/*.ts']

/** What 0.7 reported about an app that came from 0.6, which 0.7.2 is the last release to move. */
export const LAST_OF_0_6_RENAMES: readonly Rename[] = [
  { release: '0.8.0', kind: 'cli', from: 'data.layout', to: null, change: 'removed', section: LAST_OF_0_6, note: 'it listed the 0.6 files that 0.7 replaced: 0.7.2 is the last version that moves them', scope: SCRIPTS, match: '\\bdata\\.layout\\b' },
  { release: '0.8.0', kind: 'cli', from: 'data.pools', to: null, change: 'removed', section: LAST_OF_0_6, note: 'it reported the workpool backfill, which 0.7 ran; the error code `pools-failed` went with it', scope: SCRIPTS, match: '\\bdata\\.pools\\b|\\bpools-failed\\b' },
  { release: '0.8.0', kind: 'cli', from: 'deployment-removed-env', to: null, change: 'removed', section: LAST_OF_0_6, note: 'the doctor finding about variables that releases before 0.7 read', scope: SCRIPTS, match: '\\bdeployment-removed-env\\b' },
  { release: '0.8.0', kind: 'cli', from: 'credits-not-carried', to: null, change: 'removed', section: LAST_OF_0_6, note: '`billing sync` no longer looks for credit balances from 0.6: finish 0.7.2\'s `billing resync` first', scope: SCRIPTS, match: '\\bcredits-(?:not-carried|unread)\\b' },
  { release: '0.8.0', kind: 'cli', from: 'credits-unread', to: null, change: 'removed', section: LAST_OF_0_6, note: '`billing sync` no longer looks for credit balances from 0.6: finish 0.7.2\'s `billing resync` first', scope: SCRIPTS, match: '\\bcredits-(?:not-carried|unread)\\b' },
  { release: '0.8.0', kind: 'cli', from: 'removed-command', to: null, change: 'removed', section: LAST_OF_0_6, note: '`status` and `inbox`, which 0.7 replaced with `doctor` and `email inbox`, are unknown commands now', scope: SCRIPTS, match: '\\bremoved-command\\b' },
  { release: '0.8.0', kind: 'export', from: 'purchaserEmail', to: 'purchaserUserId', change: 'removed', section: LAST_OF_0_6, note: 'an optional field of `Gift` that 0.7 never wrote', scope: GIFT_READERS, match: '\\bpurchaserEmail\\b' },
  { release: '0.8.0', kind: 'export', from: 'billingCustomerId', to: 'purchaserEntityId', change: 'removed', section: LAST_OF_0_6, note: 'an optional field of `Gift` that 0.7 never wrote', scope: GIFT_READERS, match: '\\bbillingCustomerId\\b' },
  { release: '0.8.0', kind: 'export', from: 'discountId', to: null, change: 'removed', section: LAST_OF_0_6, note: 'an optional field of `Gift` that 0.7 never wrote; the `discountId` of a checkout stays', scope: GIFT_READERS, match: '\\bgift\\??\\.discountId\\b' },
  { release: '0.8.0', kind: 'export', from: 'claimOrderId', to: null, change: 'removed', section: LAST_OF_0_6, note: 'an optional field of `Gift` that 0.7 never wrote', scope: GIFT_READERS, match: '\\bclaimOrderId\\b' },
]
