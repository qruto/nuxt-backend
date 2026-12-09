import { describe, expect, it } from 'vitest'
import { countSuppressions, measureDocs, overBudget, readBudgets } from '../../scripts/budgets.mjs'

// The two budgets that need no build: the docs' size per tab and the
// suppressed fallow security candidates. Here rather than in the unit
// project, so a docs-only change, which skips the `test` job, still meets
// them. `pnpm budgets:update docs security-sink` moves both.
describe('the budgets read from the tree', () => {
  const budgets = readBudgets()
  const docs = budgets.docs!
  const sink = budgets['security-sink']!

  it.each(Object.entries(measureDocs()))('the %s docs tab fits its pages and words', (tab, measured) => {
    expect(overBudget({ [tab]: measured }, docs.ceiling), 'run `pnpm budgets:update docs` and say in the change why the docs grew').toEqual([])
  })

  it('has no ceiling for a docs tab that is gone', () => {
    expect(Object.keys(docs.ceiling)).toEqual(Object.keys(measureDocs()))
  })

  it('holds the security-sink suppressions at or under their count', () => {
    const measured = countSuppressions()
    expect(overBudget(measured, sink.ceiling), 'a new suppression is a reviewed `pnpm budgets:update security-sink`, with its reason at the site').toEqual([])
    // A suppression removed lowers the ceiling with it, so the count only goes down.
    expect(sink.measured, 'run `pnpm budgets:update security-sink` to lower the ceiling').toEqual(measured)
  })
})
