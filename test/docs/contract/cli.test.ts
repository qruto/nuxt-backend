import { describe, expect, it } from 'vitest'
import { PACKAGE_MIGRATIONS } from '../../../src/convex/core/package-migrations'
import { EMAIL_LIMITS, RATE_VOLUME } from '../../../src/cli/posture'
import { HSTS_MIN_AGE } from '../../../src/cli/probes'
import { FINDING_DOCS } from '../../../scripts/docs-lookups/index.mjs'
import { contentFile, read } from '../helpers'

// The docs contract (shared.ts says what it holds) for the CLI: a section per
// command, doctor --prod's thresholds, and the upgrade command.

describe('CLI', () => {
  const commands = [...read('src/cli/main.ts').matchAll(/subCommands: \{([^}]+)\}/g)].flatMap(m => m[1]!.split(',').map(s => s.trim().split(':')[0]!.trim()).filter(Boolean))
  const page = read(contentFile('/docs/reference/cli'))

  it('reads the commands', () => {
    expect(commands).toEqual(expect.arrayContaining(['init', 'doctor', 'env', 'billing']))
  })

  it.each(commands.filter(c => !['env', 'billing', 'access', 'email', 'push', 'rotate'].includes(c)))('`%s` has a section on the CLI page', (command) => {
    expect(page).toContain(`## \`${command}\``)
  })

  it('documents the nested commands', () => {
    expect(page).toContain('## `env push`')
    expect(page).toContain('## `env rotate`')
    expect(page).toContain('## `billing sync`')
    expect(page).toContain('## `billing resync`')
    expect(page).toContain('## `access admit`')
  })

  it('has no section for a simulator: `simulate` is not a command', () => {
    expect(commands).not.toContain('simulate')
    expect(page).not.toMatch(/^## `simulate/m)
  })

  it('documents the agent files init writes, and how to skip them', () => {
    const init = page.slice(page.indexOf('## `init`'), page.indexOf('## `dev`'))
    expect(init).toContain('--no-agents')
    expect(init).toContain('AGENTS.md')
    expect(init).toContain('.mcp.json')
  })
})

describe('doctor --prod\'s thresholds', () => {
  /** A rate as the docs write it: `4%`, `0.08%`. */
  const percent = (rate: number) => `${Number((rate * 100).toPrecision(6))}%`
  const bounce = percent(EMAIL_LIMITS.bounce)
  const complaint = percent(EMAIL_LIMITS.complaint)

  it('states the provider\'s bounce and complaint limits as the check applies them', () => {
    const pages = ['website/content/docs/04.build/3.email/3.delivery/1.deliverability.md', 'website/content/docs/06.ship/2.checklist.md']
    for (const text of [...pages.map(read), FINDING_DOCS['email-reputation']!.checks]) {
      expect(text).toContain(bounce)
      expect(text).toContain(complaint)
    }
  })

  it('states the volume below which a rate above its limit only warns', () => {
    expect(read('website/content/docs/06.ship/2.checklist.md')).toContain(`on ${RATE_VOLUME} sends or more`)
    expect(FINDING_DOCS['email-reputation']!.checks).toContain(`once ${RATE_VOLUME} or more were sent`)
    expect(FINDING_DOCS['email-reputation']!.prodFails).toContain(`${RATE_VOLUME} sends or more`)
  })

  it('states the least HSTS lifetime as a day', () => {
    expect(HSTS_MIN_AGE).toBe(24 * 60 * 60)
    expect(FINDING_DOCS['site-https']!.checks).toContain('for a day or more')
  })
})

describe('nuxt-backend upgrade', () => {
  const cli = read(contentFile('/docs/reference/cli'))
  const section = cli.slice(cli.indexOf('## `upgrade`'), cli.indexOf('\n## ', cli.indexOf('## `upgrade`') + 1))

  /** The rows of the table whose first column is headed `heading`. */
  const tableRows = (heading: string) => {
    const table = section.slice(section.indexOf(`| \`${heading}\` |`)).split('\n\n')[0]!
    return [...table.matchAll(/^\| `([a-z-]+)` \| /gm)].map(match => match[1]!)
  }

  it('names every state of the data step, and only those', () => {
    const source = read('src/cli/upgrade/data.ts')
    const union = source.slice(source.indexOf('export type DataState'), source.indexOf('\n', source.indexOf('export type DataState')))
    const states = [...union.matchAll(/'([a-z-]+)'/g)].map(match => match[1]!)
    expect(states.length).toBeGreaterThan(5)
    expect(tableRows('migrations.state')).toEqual(states)
  })

  it('names every state of the workpool step, and only those', () => {
    const source = read('src/cli/upgrade/pools.ts')
    const line = source.slice(source.indexOf('  state: \'started\''), source.indexOf('\n', source.indexOf('  state: \'started\'')))
    const states = [...line.matchAll(/'([a-z-]+)'/g)].map(match => match[1]!)
    expect(states).toEqual(['started', 'none', 'pending', 'skipped', 'failed'])
    expect(tableRows('pools.state')).toEqual(states)
  })

  it('lists every package migration, with its release, where the migrations page lists them', () => {
    const page = read(contentFile('/docs/build/data/jobs/migrations'))
    const table = page.slice(page.indexOf('## The package\'s own migrations'))
    const rows = [...table.matchAll(/^\| `(\w+)` \| ([\d.]+) \|/gm)].map(([, name, since]) => ({ name, since }))
    expect(rows).toEqual(PACKAGE_MIGRATIONS.map(({ name, since }) => ({ name, since })))
  })

  it('is what the Upgrade page starts with', () => {
    const upgrade = read(contentFile('/docs/operate/releases/upgrade'))
    expect(upgrade.slice(0, upgrade.indexOf('\n## '))).toContain('npx nuxt-backend upgrade --dry-run')
  })
})
