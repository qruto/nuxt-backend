/**
 * Auth › Access › Require a recent sign-in: the sensitive-action table
 * (SENSITIVE_ACTIONS in src/convex/core/sensitive-actions.ts) as two tables, the
 * auth routes and the packaged functions, every row that asks for a
 * recent sign-in or refuses an administrator's visit, the functions that ask
 * first. The rest, which a visit may use at any age, is left out: the page is
 * about who is stopped, and every public write has a row.
 */
import { SENSITIVE_ACTIONS } from '../../src/convex/core/sensitive-actions.ts'
import { blocks, code, table } from './markdown.mjs'

/** How recent a sign-in a row takes, in words. */
function signInWindow(ms) {
  if (ms === null) return 'no'
  const seconds = ms / 1000
  return seconds % 60 === 0 ? `${seconds / 60} min` : `${seconds} s`
}

/** The limits a row spends, each with what its bucket is keyed by. */
function limits(limit) {
  if (!limit) return ''
  return Object.entries(limit).flatMap(([key, names]) => [names].flat().map(name => `${code(name)} (${key})`)).join(', ')
}

/** Whether a row stops anyone: an old sign-in, or a visit. */
const stops = row => row.recentSignIn !== null || row.impersonation === 'refused'

/** One table of rows. */
function rowsTable(first, entries) {
  return table([first, 'Recent sign-in', 'Impersonated session', 'Limits'], entries.map(([key, row]) => [
    code(key),
    signInWindow(row.recentSignIn),
    row.impersonation === 'refused' ? 'refused' : 'allowed',
    limits(row.limit),
  ]))
}

/** The routes, then the functions. */
export function sensitiveActionsTable() {
  const entries = Object.entries(SENSITIVE_ACTIONS).filter(([, row]) => stops(row))
  const functions = entries.filter(([key]) => !key.startsWith('/'))
  return blocks(
    rowsTable('Auth route', entries.filter(([key]) => key.startsWith('/'))),
    rowsTable('Function', [...functions.filter(([, row]) => row.recentSignIn !== null), ...functions.filter(([, row]) => row.recentSignIn === null)]),
  )
}
