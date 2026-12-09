/**
 * The lookups that render the next release's spec rather than today's code:
 * the import paths 0.7.0 promises (test/fixtures/upgrade/0.7.0/surface.next.json)
 * and the security invariants (test/security/invariants.ts). Each is marked
 * `next`, so it writes into a page ahead of the code (index.mjs).
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { GROUPS, INVARIANTS, invariantStatus } from '../../test/security/invariants.ts'
import { blocks, codes, table } from './markdown.mjs'
import { root } from './source.mjs'

/** One row per import path 0.7.0 promises: its values, and how many types it exports. */
export function surfaceNextTable() {
  const next = JSON.parse(readFileSync(join(root, 'test/fixtures/upgrade/0.7.0/surface.next.json'), 'utf8'))
  return table(['Import path', 'Values', 'Types'], Object.entries(next.entrypoints).map(([path, { values, types, summary }]) => [
    `\`${path}\``,
    summary ?? codes(values),
    String(types.length),
  ]))
}

/**
 * The guarantees, grouped the way a developer recognises them: per group a
 * line on how the tests hold it, then a table of what is guaranteed, what it
 * protects from, its status (the tests once there are any) and its id.
 */
export function invariantsTable() {
  return blocks(GROUPS.flatMap(({ name, held }) => [
    `**${name}.** ${held}`,
    table(['What is guaranteed', 'What it protects you from', 'Status', 'Id'], INVARIANTS.filter(item => item.group === name).map(item => [
      item.statement,
      item.protects,
      item.tests.length > 0 ? `${invariantStatus(item)}: ${codes(item.tests)}` : invariantStatus(item),
      `\`${item.id}\``,
    ])),
  ]))
}
