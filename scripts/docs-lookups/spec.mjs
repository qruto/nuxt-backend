/**
 * The security invariants (src/guidance/invariants.ts), each with its tests.
 */
import { GROUPS, INVARIANTS } from '../../src/guidance/invariants.ts'
import { blocks, codes, table } from './markdown.mjs'

/**
 * The guarantees, grouped the way a developer recognises them: per group a
 * line on how the tests hold it, then a table of what is guaranteed, what it
 * protects from, the tests and its id.
 */
export function invariantsTable() {
  return blocks(GROUPS.flatMap(({ name, held }) => [
    `**${name}.** ${held}`,
    table(['What is guaranteed', 'What it protects you from', 'Tests', 'Id'], INVARIANTS.filter(item => item.group === name).map(item => [
      item.statement,
      item.protects,
      codes(item.tests),
      `\`${item.id}\``,
    ])),
  ]))
}
