import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// Every function the package's modules export carries its own doc comment,
// right above it. TypeDoc and an editor's hover read the comment that
// directly precedes a declaration: a helper slipped in between leaves the
// export undocumented, and the generated reference silently loses its
// description and examples.

const root = fileURLToPath(new URL('../..', import.meta.url))
const DIRS = [
  'src/convex',
  'src/convex/core',
  'src/convex/core/monitoring',
  'src/convex/auth',
  'src/convex/auth/account',
  'src/convex/auth/admin',
  'src/convex/billing/referrals',
  'src/convex/email',
  'src/convex/email/announcements',
  'src/convex/email/inbound',
  'src/convex/email/lifecycle',
  'src/convex/email/notifications',
  'src/convex/email/preferences',
  'src/convex/ai/reports',
  'src/convex/data',
  'src/convex/access',
  'src/convex/access/waitlist',
  'src/convex/flags',
  'src/convex/events',
  'src/convex/labels',
  // Every domain's composables folder.
  ...readdirSync(join(root, 'src/runtime'), { recursive: true, encoding: 'utf8' }).map(dir => dir.replaceAll('\\', '/')).filter(dir => /^[a-z]+\/composables$/.test(dir)).sort().map(dir => `src/runtime/${dir}`),
  'src/runtime/test-utils',
]
// The entry files of the two domains whose other files are not held to this yet.
const FILES = [
  'src/convex/billing/index.ts',
  'src/convex/billing/catalog.ts',
  'src/convex/billing/launch.ts',
  'src/convex/billing/test-billing.ts',
  'src/convex/ai/index.ts',
  'src/convex/ai/jobs-policy.ts',
  'src/convex/ai/test-models.ts',
  'src/convex/ai/test-moderation.ts',
]

const sources = [
  ...DIRS.flatMap(dir => readdirSync(join(root, dir))
    .filter(name => name.endsWith('.ts') && !name.endsWith('.d.ts'))
    .map(name => join(root, dir, name))),
  ...FILES.map(file => join(root, file)),
]

/** Exported functions with anything but a doc comment right above them. */
function undocumented(source: string): string[] {
  return [...source.matchAll(/^export (?:async )?function (\w+)/gm)]
    .filter(match => !source.slice(0, match.index).trimEnd().endsWith('*/'))
    .map(match => match[1]!)
}

describe('exported functions', () => {
  it('reads the package\'s modules', () => {
    expect(sources.length).toBeGreaterThan(40)
  })

  it('each carry a doc comment directly above them', () => {
    const missing = sources.flatMap(file => undocumented(readFileSync(file, 'utf8')).map(name => `${relative(root, file)}: ${name}`))
    expect(missing).toEqual([])
  })

  it('a helper between a doc comment and its export counts as missing', () => {
    expect(undocumented('/** Docs. */\nexport function a() {}\n')).toEqual([])
    expect(undocumented('/** Docs. */\nfunction helper() {}\n\nexport function b() {}\n')).toEqual(['b'])
  })
})
