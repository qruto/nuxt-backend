import { describe, expect, it } from 'vitest'
import { IMPERSONATION_SESSION_SECONDS } from '#hub/constants'
import { REQUIRED_FUNCTION_EXPORTS } from '../../../src/contract'
import { LABELS } from '#hub/labels'
import { SENSITIVE_ACTIONS } from '../../../src/convex/core/sensitive-actions'
import { ADMIN_TABS } from '../../../src/runtime/auth/components/admin/admin-tabs'
import { contentFile, read } from '../helpers'

// The docs contract (shared.ts says what it holds) for the UI: the admin
// console pages.

describe('the admin console pages', () => {
  // The how-to restates the console's tabs, the admin routes' rows of the
  // sensitive-action table and setupAdmin's reads; the impersonation page
  // states how long a visit lasts. Each is held to the code that decides it.
  const howTo = read(contentFile('/docs/build/auth/admin'))
  const impersonation = read(contentFile('/docs/build/auth/admin/impersonation'))
  /** The body rows of the first table after a heading row that starts with `header`, as cells. */
  const tableAfter = (page: string, header: string) => {
    const table = page.slice(page.indexOf(header)).split('\n\n')[0]!
    return table.split('\n').slice(2).map(row => row.split('|').slice(1, -1).map(cell => cell.trim()))
  }

  it('lists the console\'s tabs in their order, by their labels', () => {
    expect(tableAfter(howTo, '| Tab |').map(([tab]) => tab)).toEqual(ADMIN_TABS.map(tab => LABELS.admin.tabs[tab.key as keyof typeof LABELS.admin.tabs]))
  })

  it('says which admin routes ask for a recent sign-in, and that each spends the admin limit', () => {
    const rows = tableAfter(howTo, '| Action | Route |')
    expect(rows.length).toBeGreaterThan(0)
    for (const [, routes, recent] of rows) {
      for (const [, route] of routes!.matchAll(/`(\/admin\/[a-z-]+)`/g)) {
        const row = SENSITIVE_ACTIONS[route!]
        expect(row, route).toBeDefined()
        expect(recent!.startsWith('yes'), route).toBe(row!.recentSignIn !== null)
        expect(row!.limit, route).toMatchObject({ caller: 'admin' })
      }
    }
  })

  it('names setupAdmin\'s reads, and only those', () => {
    const fields = [...howTo.matchAll(/:::field\{name="(\w+)" type="query"\}/g)].map(match => match[1])
    expect(fields).toEqual([...REQUIRED_FUNCTION_EXPORTS.admin])
  })

  it('states how long a visit lasts', () => {
    const word = ({ 10: 'ten', 15: 'fifteen', 20: 'twenty', 30: 'thirty' } as Record<number, string>)[IMPERSONATION_SESSION_SECONDS / 60]
    expect(word, 'the window, in a word the pages use').toBeDefined()
    expect(impersonation).toContain(`**${word![0]!.toUpperCase()}${word!.slice(1)} minutes at most.**`)
  })
})
