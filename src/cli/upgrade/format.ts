/** `nuxt-backend upgrade`'s report as the terminal shows it: a section per step, then what to run next. */
import type { UpgradeReport } from '../upgrade'
import { countOf } from '../erasures'
import { formatEjected } from './ejected'

/** Indent each line of a block, a diff's. */
const indented = (block: string) => block.split('\n').map(line => `      ${line}`)

/** The header: the version the app moves from (left out when its AGENTS.md names none) and to, and whether this is a dry run. */
function header(report: UpgradeReport): string[] {
  return [`nuxt-backend upgrade: ${report.from ? `${report.from} → ` : 'to '}${report.to}${report.dryRun ? ' — dry run, nothing written' : ''}`]
}

/** What the repairs wrote and changed. */
function scaffold(report: UpgradeReport): string[] {
  const { written, changes, diffs = [] } = report.scaffold
  const lines = ['Scaffold (the repairs `doctor --fix` makes)']
  if (written.length === 0 && changes.length === 0) lines.push('  · nothing to repair')
  lines.push(...written.map(file => `  ${report.dryRun ? 'would write' : '✓ wrote'} ${file}`))
  lines.push(...changes.map(change => `  ${report.dryRun ? 'would change' : '✓'} ${change}`))
  return [...lines, ...diffs.flatMap(indented)]
}

/** The move from 0.6's layout: the files both layouts name, and the 0.6 files left for the app's author to delete. */
function layout(report: UpgradeReport): string[] {
  const { moved, replaced, kept, delete: leftover } = report.layout
  if (!moved && leftover.length === 0) return []
  const lines = ['Layout (0.6\'s file per domain → backend.ts)']
  lines.push(...replaced.map(file => `  ${report.dryRun ? 'would replace' : '✓ replaced'} ${file} with the managed file`))
  lines.push(...kept.map(({ file, reads }) => `  · ${file} is yours and stays: ${reads}`))
  if (leftover.length > 0) {
    lines.push('  Nothing is deleted. Move each file\'s options into defineBackend in backend.ts, then delete:')
    lines.push(...leftover.map(file => `    ${file}`))
    lines.push('  Until they are gone, their functions deploy beside the packaged ones.')
  }
  return [...lines, '']
}

/** What the lock gained, lost and saw change: the app's public API, as this version moves it. */
function lock(report: UpgradeReport): string[] {
  const { added, removed, changed } = report.api
  if (added.length + removed.length + changed.length === 0) return []
  const lines = ['Public API (api.lock.json)']
  lines.push(...added.map(fn => `  + ${fn.name} (${fn.kind}, ${fn.domain})`))
  lines.push(...removed.map(name => `  - ${name}`))
  lines.push(...changed.map(name => `  ~ ${name}: its arguments or its return changed`))
  return [...lines, '']
}

const MARKS = { done: '✓', running: '…', pending: '·', failed: '✗' } as const

/** Where the deployment is with each package migration, or why the step did not run. */
function data(report: UpgradeReport): string[] {
  const { deployment, state, reason, migrations } = report.migrations
  const lines = [`Data (the package's own migrations, ${deployment} deployment)`]
  if (reason) return [...lines, `  ${state === 'failed' ? '✗' : '·'} ${state}: ${reason}`]
  if (state === 'none') lines.push('  · this version has none')
  for (const migration of migrations) {
    const read = migration.processed ? ` (${migration.processed} read)` : ''
    lines.push(`  ${MARKS[migration.state]} ${migration.name.padEnd(20)} ${migration.state}${read} — ${migration.does}${migration.error ? `: ${migration.error}` : ''}`)
  }
  if (state === 'running') lines.push('  The migrations go on in the deployment; run the command again to see them finish.')
  return lines
}

/** Where the workpool backfill stands on the deployment's pools. */
function pools(report: UpgradeReport): string[] {
  const { state, pools: started, failed, reason } = report.pools
  const lines = ['Workpools (the backfill each pool runs before workpool 0.5)']
  if (reason) return [...lines, `  · ${state}: ${reason}`]
  if (state === 'none') lines.push('  · no pool on the deployment has the backfill')
  lines.push(...started.map(component => `  ✓ ${component}: started; it goes on in the deployment`))
  lines.push(...failed.map(({ component, reason }) => `  ✗ ${component}: ${reason}`))
  return lines
}

/** The account deletions and sweeps an earlier release scheduled under names this one moved. */
function erasures(report: UpgradeReport): string[] {
  const { state, deletions, due, retries, sweeps, reason } = report.erasures
  const lines = ['Account deletions (scheduled again under this version\'s function)']
  const counted = [
    ...deletions > 0 ? [`${countOf(deletions, 'deletion')} (${due} past ${due === 1 ? 'its' : 'their'} date)`] : [],
    ...retries > 0 ? [countOf(retries, 'retry', 'retries')] : [],
  ].join(', ')
  if (state === 'pending') lines.push(`  · would schedule again: ${counted}. An account past its date is erased at once`)
  if (state === 'rescheduled') lines.push(`  ✓ scheduled again: ${counted}`)
  if (state === 'none') lines.push('  · every one has the call that carries it out')
  if (reason) lines.push(`  ${state === 'failed' ? '✗' : '·'} ${state}: ${reason}`)
  lines.push(...sweeps.map(name => `  ✓ the ${name} sweep registered again`))
  return lines
}

/** The report as the terminal shows it. */
export function formatUpgrade(report: UpgradeReport): string[] {
  return [
    ...header(report),
    '',
    ...scaffold(report),
    '',
    ...layout(report),
    ...lock(report),
    ...(report.ejected.length ? [...formatEjected(report.ejected), ''] : []),
    ...data(report),
    '',
    ...pools(report),
    '',
    ...erasures(report),
    '',
    'Next',
    ...report.next.map(command => `  ${command}`),
  ]
}
