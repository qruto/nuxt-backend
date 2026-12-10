import { describe, expect, it } from 'vitest'
import { aheadOfCode, at, contentFile, interfaceKeys, read, walk } from '../helpers'
import { entries, prose } from './shared'

// The docs contract (shared.ts says what it holds) for auth: the route
// middleware and the page guard the docs describe, and the composables'
// actions as the docs call them.

/** The skills users' agents load, their generated references included: they ship with the package. */
const skillDocs = walk('skills', ['.md'])

/** The text between the bracket at `open` and the one that closes it. */
function balanced(text: string, open: number): string {
  let depth = 0
  for (let index = open; index < text.length; index++) {
    if ('{[('.includes(text[index]!)) depth++
    else if ('}])'.includes(text[index]!) && --depth === 0) return text.slice(open + 1, index)
  }
  return text.slice(open + 1)
}

/** The keys of every `auth` rules object a `definePageMeta({ … })` in a text writes, shorthand included. */
function pageRuleKeys(text: string): string[] {
  return [...text.matchAll(/definePageMeta\(\s*\{/g)].flatMap((call) => {
    const auth = entries(balanced(text, call.index + call[0].length - 1)).find(entry => /^auth\s*:\s*\{/.test(entry))
    if (!auth) return []
    return entries(balanced(auth, auth.indexOf('{'))).flatMap(entry => entry.match(/^(\w+)/)?.[1] ?? [])
  })
}

describe('route middleware', () => {
  // The package names no route middleware: `definePageMeta({ auth })` is the
  // one page guard, and the base module's `convex-auth` is hidden, so a page
  // naming either fails to resolve its middleware. The two show only in
  // rename rows, each to `auth: true`. The skills ship to users' agents, so
  // they are read too. Convex Auth mode is the exception: there the base
  // module's `convex-auth` is the page guard, and its page names it.
  it.each([...prose, ...skillDocs])('%s names no package middleware, outside a rename row', (file) => {
    const convexAuthMode = file.endsWith('/04.build/1.auth/7.convex-auth.md')
    for (const line of read(file).split('\n')) {
      for (const [, name] of line.matchAll(/middleware:\s*'([^']+)'/g)) {
        if (line.includes('auth: true') || (convexAuthMode && name === 'convex-auth')) continue
        expect(name, `${file} uses middleware '${name}': ${line.trim()}`).not.toMatch(/^(?:auth|convex-auth)$/)
      }
    }
  })
})

describe('page guard', () => {
  // A page ahead of the code (`status: planned` or `changing`,
  // website/shared/planned.ts) shows the rules as its unit leaves them, so it
  // may write a rule the guard reads only once that unit lands, and Protect
  // pages, when it is ahead, keeps a row for each rule and reason that stays.
  const source = at('src/runtime/auth/utils/access-rules.ts')
  const rules = interfaceKeys(source, 'PageAccessRules')
  const reasons = [...(read(source).match(/ACCESS_DENIED_REASONS\b[^=]*=\s*\[([^\]]*)\]/)?.[1] ?? '').matchAll(/'(\w+)'/g)].map(([, reason]) => reason!)
  const file = contentFile('/docs/build/auth/access/pages')
  const page = read(file)
  /** The first cells of a page's table rows: `| \`role\` | … |` → `role`. */
  const rowKeys = [...page.matchAll(/^\| `([^`]+)` \|/gm)].map(([, key]) => key!)
  const described = (names: string[]) => aheadOfCode(file) ? names.filter(name => rowKeys.includes(name)) : names

  it('reads the rules and the reasons', () => {
    expect(rules).toEqual(expect.arrayContaining(['role', 'workspace', 'feature', 'hidden']))
    expect(reasons).toEqual(expect.arrayContaining(['role', 'workspace', 'feature', 'banned']))
    expect(described(rules)).toContain('role')
  })

  it.each(described(rules))('the rule `%s` has a row on Protect pages', (rule) => {
    expect(rowKeys).toContain(rule)
  })

  it.each(described(reasons))('the 403\'s reason `%s` has a row on Protect pages', (reason) => {
    expect(rowKeys).toContain(reason)
  })

  it.each([...prose, ...skillDocs].filter(file => !aheadOfCode(file)))('%s writes only rules the guard reads in `definePageMeta({ auth })`', (file) => {
    for (const key of pageRuleKeys(read(file))) {
      expect(rules, `${file} writes the page rule \`${key}\``).toContain(key)
    }
  })

  it('reads the keys of a page\'s rules, nested values and shorthand included', () => {
    expect(pageRuleKeys('definePageMeta({ layout: \'x\', auth: { role: [\'a\', \'b\'], permission: { user: [\'ban\'] } } })')).toEqual(['role', 'permission'])
    expect(pageRuleKeys('`definePageMeta({ auth: { role, workspaceRole } })` and `auth: { title }`')).toEqual(['role', 'workspaceRole'])
    expect(pageRuleKeys('definePageMeta({ middleware: \'auth\' })')).toEqual([])
  })
})

describe('composable actions are never unwrapped again', () => {
  // useAuth, useWorkspace and usePasskeys resolve with their data and
  // reject on failure. `unwrapAuth(await …)` stays only for a raw client call
  // (`client.…`), whose `{ data, error }` answer still needs it: around a
  // composable's action it reads a field of the data as if it were the
  // answer, and quietly gets `undefined`.
  const built = (path: string) => /\/(?:node_modules|\.nuxt|\.output|\.data|_generated)(?:\/|$)/.test(path)
  const files = [
    ...prose,
    ...walk('src', ['.ts', '.vue']),
    ...walk('skills', ['.md']),
    ...['website/pages', 'website/components', 'website/layouts', 'website/utils', 'examples', 'templates']
      .flatMap(dir => walk(dir, ['.vue', '.ts', '.md'], built)),
  ]
  /** What each `unwrapAuth(await X)` awaits, where X is not a raw client call (a step machine's `live(…)` around one included). */
  const unwrappedActions = (text: string) => [...text.matchAll(/\bunwrapAuth\s*(?:<(?:[^<>]|<[^<>]*>)*>)?\(\s*await\s+([^\n]{0,60})/g)]
    .map(([, awaited]) => awaited!.trim())
    .filter(awaited => !/^\(?\s*(?:live\(\s*)?(?:client|authClient|auth\.client|useAuth\(\)\.client)\b/.test(awaited))

  it('reads what an unwrap awaits', () => {
    expect(unwrappedActions('unwrapAuth(await auth.deleteAccount())')).toEqual(['auth.deleteAccount())'])
    expect(unwrappedActions('const w = unwrapAuth<Workspace>(await workspace.create({ name }))')).toEqual(['workspace.create({ name }))'])
    expect(unwrappedActions('unwrapAuth<{ users: Row[] }>(await (client as never).admin.listUsers())')).toEqual([])
    expect(unwrappedActions('unwrapAuth(await client.signOut())')).toEqual([])
    expect(unwrappedActions('unwrapAuth(await live(client.signOut()))')).toEqual([])
    expect(unwrappedActions('unwrapAuth(await live(auth.deleteAccount()))')).toEqual(['live(auth.deleteAccount()))'])
  })

  it('no file unwraps a composable\'s action', () => {
    const offenders = files.flatMap(file => unwrappedActions(read(file)).map(awaited => `${file.replace(`${process.cwd()}/`, '')}: unwrapAuth(await ${awaited}`))
    expect(offenders).toEqual([])
  })
})
