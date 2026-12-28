import type { Rename } from '../index'
import { PRODUCTION_FLAG } from './sections'

/** The deployment a command without `--prod` writes from 0.8.0 on: a dev one alone, whatever the env selects. */
export const TARGET_RENAMES: readonly Rename[] = [
  { release: '0.8.0', kind: 'cli', from: 'CONVEX_DEPLOYMENT=prod:…', to: '--prod --yes', change: 'reshaped', section: PRODUCTION_FLAG, note: 'without `--prod` a command that writes is refused, with exit code `2`, on anything but a dev deployment: `CONVEX_DEPLOYMENT` has to say `dev:<name>`, and a self-hosted dev backend `BACKEND_ENVIRONMENT=development`', scope: ['package.json', '.github/workflows/*.yml', 'scripts/**'], match: 'CONVEX_DEPLOYMENT=[\'"]?prod:' },
]
