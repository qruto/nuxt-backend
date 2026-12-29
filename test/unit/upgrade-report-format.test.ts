import { describe, expect, it } from 'vitest'
import type { UpgradeReport } from '../../src/cli/upgrade'
import { formatUpgrade } from '../../src/cli/upgrade/format'

// `nuxt-backend upgrade` at a terminal: the report as the lines a person
// reads, a section per step and the commands to run next. Built from the
// report alone, so each case here is a report the command can produce.

function report(overrides: Partial<UpgradeReport> = {}): UpgradeReport {
  return {
    from: '0.7.2',
    to: '0.8.0',
    dryRun: false,
    scaffold: { written: [], changes: [] },
    api: { added: [], removed: [], changed: [] },
    ejected: [],
    migrations: { deployment: 'dev', state: 'done', migrations: [] },
    erasures: { state: 'none', deletions: 0, due: 0, retries: 0, sweeps: [] },
    next: ['npx nuxt-backend doctor', 'npx nuxt typecheck'],
    ...overrides,
  }
}

/** The lines of one section: from its heading to the blank line after it. */
function section(lines: string[], heading: string): string[] {
  const start = lines.findIndex(line => line.startsWith(heading))
  const end = lines.indexOf('', start)
  return lines.slice(start, end === -1 ? undefined : end)
}

describe('upgrade at a terminal', () => {
  it('says which account deletions are scheduled again, how many are erased at once, and what a deployment refused', () => {
    const lines = (erasures: Partial<UpgradeReport['erasures']>) => section(formatUpgrade(report({ erasures: { state: 'none', deletions: 0, due: 0, retries: 0, sweeps: [], ...erasures } })), 'Account deletions').slice(1)
    expect(lines({})).toEqual(['  · every one has the call that carries it out'])
    expect(lines({ state: 'pending', deletions: 3, due: 1, retries: 1 })).toEqual(['  · would schedule again: 3 deletions (1 past its date), 1 retry. An account past its date is erased at once'])
    expect(lines({ state: 'rescheduled', deletions: 1000, due: 2, sweeps: ['gift'] })).toEqual(['  ✓ scheduled again: 1,000 or more deletions (2 past their date)', '  ✓ the gift sweep registered again'])
    expect(lines({ state: 'needs-push', reason: 'push it first' })).toEqual(['  · needs-push: push it first'])
    expect(lines({ state: 'failed', deletions: 1, reason: 'offline' })).toEqual(['  ✗ failed: offline'])
  })

  it('says a dry run writes nothing, and shows each repair it would make with its diff', () => {
    const lines = formatUpgrade(report({
      dryRun: true,
      scaffold: { written: ['backend/billing.ts'], changes: ['convex.json: functions → backend'], diffs: ['--- a/convex.json\n+++ b/convex.json\n@@ -1 +1 @@'] },
    }))
    expect(lines[0]).toBe('nuxt-backend upgrade: 0.7.2 → 0.8.0 — dry run, nothing written')
    expect(section(lines, 'Scaffold')).toEqual([
      'Scaffold (the repairs `doctor --fix` makes)',
      '  would write backend/billing.ts',
      '  would change convex.json: functions → backend',
      '      --- a/convex.json',
      '      +++ b/convex.json',
      '      @@ -1 +1 @@',
    ])
  })

  it('names the new version alone when the app does not say which one it had', () => {
    expect(formatUpgrade(report({ from: null }))[0]).toBe('nuxt-backend upgrade: to 0.8.0')
  })

  it('says what a run wrote, and that a scaffold already right needs nothing', () => {
    const wrote = formatUpgrade(report({ scaffold: { written: ['backend/billing.ts'], changes: ['restored backend/email.ts'] } }))
    expect(wrote[0]).toBe('nuxt-backend upgrade: 0.7.2 → 0.8.0')
    expect(section(wrote, 'Scaffold').slice(1)).toEqual(['  ✓ wrote backend/billing.ts', '  ✓ restored backend/email.ts'])

    expect(section(formatUpgrade(report()), 'Scaffold').slice(1)).toEqual(['  · nothing to repair'])
  })

  it('shows how the public API moves: each function the lock gains, loses or sees change', () => {
    expect(formatUpgrade(report()).some(line => line.startsWith('Public API'))).toBe(false)
    const lines = formatUpgrade(report({ api: { added: [{ name: 'getPricing', kind: 'query', domain: 'billing' }], removed: ['oldThing'], changed: ['setFlag'] } }))
    expect(section(lines, 'Public API')).toEqual([
      'Public API (api.lock.json)',
      '  + getPricing (query, billing)',
      '  - oldThing',
      '  ~ setFlag: its arguments or its return changed',
    ])
  })

  it('lists the ejected files only when there are some', () => {
    expect(formatUpgrade(report()).some(line => line.startsWith('Ejected files'))).toBe(false)
    const lines = formatUpgrade(report({ ejected: [{ target: 'PricingPlanCard', file: 'app/components/PricingPlanCard.vue', from: '0.1.0', to: '0.2.0', changes: 2 }] }))
    expect(section(lines, 'Ejected files')).toEqual([
      'Ejected files',
      `  ${'PricingPlanCard'.padEnd(20)} ${'0.1.0 → 0.2.0'.padEnd(18)} 2 upstream changes`,
      `  ${' '.repeat(20)} npx nuxt-backend upgrade --diff PricingPlanCard`,
    ])
  })

  it('shows each package migration with how far it read, and why one failed', () => {
    const migration = { name: 'workspaceSlugs', since: '0.8.0', does: 'keeps every slug one workspace\'s' } as const
    const data = (state: 'done' | 'failed' | 'running', row: Partial<UpgradeReport['migrations']['migrations'][number]>) => section(formatUpgrade(report({
      migrations: { deployment: 'production', state, migrations: [{ ...migration, state, processed: 0, ...row }] },
    })), 'Data')
    expect(data('done', { processed: 120 })).toEqual([
      'Data (the package\'s own migrations, production deployment)',
      `  ✓ ${'workspaceSlugs'.padEnd(20)} done (120 read) — keeps every slug one workspace's`,
    ])
    expect(data('failed', { error: 'the read limit was hit' }).slice(1)).toEqual([`  ✗ ${'workspaceSlugs'.padEnd(20)} failed — keeps every slug one workspace's: the read limit was hit`])
    // Still running: they go on in the deployment, and the command is to be run again.
    expect(data('running', { processed: 40 }).slice(1)).toEqual([
      `  … ${'workspaceSlugs'.padEnd(20)} running (40 read) — keeps every slug one workspace's`,
      '  The migrations go on in the deployment; run the command again to see them finish.',
    ])
  })

  it('says a version with no migrations has none, and why the data step did not run', () => {
    expect(section(formatUpgrade(report({ migrations: { deployment: 'dev', state: 'none', migrations: [] } })), 'Data').slice(1)).toEqual(['  · this version has none'])
    expect(section(formatUpgrade(report({ migrations: { deployment: 'dev', state: 'needs-push', reason: 'the deployment runs an older backend', migrations: [] } })), 'Data').slice(1))
      .toEqual(['  · needs-push: the deployment runs an older backend'])
    expect(section(formatUpgrade(report({ migrations: { deployment: 'dev', state: 'failed', reason: 'convex run exited with code 1', migrations: [] } })), 'Data').slice(1))
      .toEqual(['  ✗ failed: convex run exited with code 1'])
  })

  it('ends with the commands to run next, in order', () => {
    const lines = formatUpgrade(report({ next: ['npx nuxt-backend dev', 'npx nuxt-backend upgrade', 'npx nuxt-backend doctor'] }))
    expect(lines.slice(lines.indexOf('Next'))).toEqual(['Next', '  npx nuxt-backend dev', '  npx nuxt-backend upgrade', '  npx nuxt-backend doctor'])
  })
})
