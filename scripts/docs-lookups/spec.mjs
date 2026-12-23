/**
 * The security invariants (src/guidance/invariants.ts), each with its status.
 * Marked `next`, so the table writes into a page ahead of the code (index.mjs).
 */
import { GROUPS, INVARIANTS, invariantStatus } from '../../src/guidance/invariants.ts'
import { blocks, codes, table } from './markdown.mjs'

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
