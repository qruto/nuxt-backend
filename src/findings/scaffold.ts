import type { FindingEntries } from './types'

/** The project's own files: codegen, the paths, brand and labels files the module generates, the dev script, the mounts and routes, the functions the composables bind to, the files that guide coding agents, `.env.example` against the names the package reads, the app's names the package's share, and the packages the last `analyze` run found bundled twice. */
export const SCAFFOLD_FINDINGS = {
  'convex-codegen': { title: 'Convex codegen' },
  // The paths file the module writes from nuxt.config, against nuxt.config.
  'paths-file': { title: 'Paths file', fixable: true },
  // The brand file the module writes from app.config, against app.config.
  'brand-file': { title: 'Brand file', fixable: true },
  // The labels file the module writes from app.config, against app.config.
  'labels-file': { title: 'Labels file', fixable: true },
  // 0.7's functions directory: backend.ts, the generated config, the managed files and the lock.
  'backend-file': { title: 'backend.ts' },
  'config-file': { title: 'Generated config', fixable: true },
  'managed-files': { title: 'Managed files', fixable: true },
  // `upgrade` rewrites the lock; `doctor --fix` writes it only when it is missing.
  'api-lock': { title: 'API lock' },
  // A public packaged function replaced without the lock saying so is production's to refuse.
  'api-overrides': { title: 'Replaced functions', prod: 'fail' },
  // What the override rule could not read, and stale `overrides` entries: never escalated.
  'api-exports': { title: 'Unchecked exports' },
  'dev-script': { title: 'Dev script', fixable: true },
  'convex-config': { title: 'Mounts and routes', fixable: true },
  'function-contract': { title: 'Function contract', fixable: true },
  'agent-files': { title: 'Agent files' },
  // The app's .env.example against the package's, and against what reads its names.
  'env-example': { title: '.env.example' },
  // Informational: a same-named component is how an app swaps a part.
  'name-collisions': { title: 'Name collisions' },
  // From the last `analyze` run, which doctor never makes itself; none until there is one.
  'bundle-duplicates': { title: 'Duplicate packages in the Convex bundle' },
} as const satisfies FindingEntries
