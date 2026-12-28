import type { NuxtPage } from '@nuxt/schema'
import { keyOf, type Magicast, type Node, parse, readTextIfPresent, walk } from '../source-text'

// The app's resolved pages as the router serves them: every address a page
// answers at, and whether `auth` rules hold there. Route rules, cache
// warnings and the admin console's guard are decided on this list.

/** A page with the addresses it answers at and whether anything guards it. */
export interface AppRoute {
  page: NuxtPage
  /** Its path and each alias, absolute, under every address of the page it is nested in. */
  addresses: string[]
  /** It has `auth` rules, or a page it is nested in does. */
  guarded: boolean
  /** Its alias, or one of a page it is nested in, is a value only known at run time. */
  hasUnreadAlias: boolean
}

/** What a `definePageMeta` may set that Nuxt extracts only when it is a literal. */
const READ_KEYS = ['auth', 'alias'] as const
type ReadKey = typeof READ_KEYS[number]

/** Whether a page's `auth` meta asks for anything, the way the page guard reads it. */
const hasAccessRules = (auth: unknown): boolean => auth !== undefined && auth !== null && auth !== false

/** The scripts of a page file: a `.vue` file's `<script>` blocks, or the file itself. */
function scriptsOf(file: string, text: string): string[] {
  return file.endsWith('.vue') ? [...text.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)].map(match => match[1]!) : [text]
}

/** The {@link READ_KEYS} that the `definePageMeta` calls of a page's script set, `undefined` aside. */
function metaKeys(magicast: Magicast, code: string): ReadKey[] {
  const keys: ReadKey[] = []
  walk(parse(magicast, code), (node) => {
    if (node.type !== 'CallExpression' || (node.callee as Node).name !== 'definePageMeta') return
    const [meta] = node.arguments as Node[]
    for (const property of (meta?.type === 'ObjectExpression' ? meta.properties : []) as Node[]) {
      const key = READ_KEYS.find(name => name === keyOf(property))
      if (key && (property.value as Node | undefined)?.name !== 'undefined') keys.push(key)
    }
  })
  return keys
}

/**
 * The keys a page sets that the build could not read: its file names them in
 * `definePageMeta`, and Nuxt extracted no value (an imported constant, a
 * variable, an expression).
 */
async function unreadKeys(page: NuxtPage): Promise<ReadKey[]> {
  const missing = READ_KEYS.filter(key => (key === 'auth' ? page.meta?.auth : page.alias) === undefined)
  if (!page.file || missing.length === 0) return []
  let text: string | undefined
  try {
    text = readTextIfPresent(page.file)
  }
  catch {
    // A page with no file of its own to read, such as a virtual one.
  }
  if (!text?.includes('definePageMeta') || !missing.some(key => text.includes(key))) return []
  const magicast = await import('magicast')
  const named = scriptsOf(page.file, text).flatMap(code => metaKeys(magicast, code))
  return missing.filter(key => named.includes(key))
}

/**
 * Every page of the tree as an {@link AppRoute}, a page before its children.
 * `auth` set to a value the build can't read counts as rules: the page guard
 * will read it at run time, so the page is kept as private as one with
 * rules the build knows.
 */
export async function appRoutes(pages: readonly NuxtPage[], parent: Omit<AppRoute, 'page'> = { addresses: [''], guarded: false, hasUnreadAlias: false }): Promise<AppRoute[]> {
  const routes: AppRoute[] = []
  for (const page of pages) {
    const unread = await unreadKeys(page)
    const paths = [page.path, ...[page.alias ?? []].flat()]
    const route: AppRoute = {
      page,
      addresses: [...new Set(paths.flatMap(path => path.startsWith('/') ? [path] : parent.addresses.map(above => `${above.replace(/\/$/, '')}/${path}`)))],
      guarded: parent.guarded || hasAccessRules(page.meta?.auth) || unread.includes('auth'),
      hasUnreadAlias: parent.hasUnreadAlias || unread.includes('alias'),
    }
    routes.push(route, ...await appRoutes(page.children ?? [], route))
  }
  return routes
}
