#!/usr/bin/env node
// What a visitor's browser fetches for a prerendered page of the site, and
// when. Fails when a page reaches code the site has no use for: the backend
// client nuxt-backend's base module adds (nuxt-convex-module's client plugin,
// Better Auth's client, convex/browser), which website/modules/no-backend-client.ts
// takes out, and motion-v, the animation library Nuxt UI depends on (Docus's
// menu toggle used it before 5.15).
//
// - Up front: the module scripts the page names (its entry and its
//   modulepreload links), and every chunk those import statically.
// - While idle: the chunks it prefetches.
// - At mount: what the page's own scripts import on demand (a lazy component,
//   an `import()` at mount).
//
// It also fails when a page names no entry script (a changed cdnURL or
// buildAssetsDir would leave nothing to check), and prints the heaviest
// initial JavaScript, gzipped, of each page type (the home page, a docs
// page), failing above that type's ceiling. The ceilings are budgets.json's
// `website` budget: `pnpm budgets:update website` moves them after a build,
// in a reviewed diff.
//
// Run after `nuxt build website`: node scripts/check-website-bundle.mjs

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { gzipSync } from 'node:zlib'

const PUBLIC = 'website/.output/public'

/** Code no page may load, by a string its chunk always carries. */
export const UNWANTED = [
  { what: 'nuxt-convex-module\'s client plugin', marker: 'nuxt-convex-module:better-auth:client' },
  { what: 'Better Auth\'s client', marker: '/get-session' },
  { what: 'convex/browser', marker: 'Attempting reconnect' },
  { what: 'motion-v', marker: 'MotionValue' },
]

/** budgets.json's `website` ceilings: what each measured, plus room to grow. Missing, every page is over. */
const BUDGET = JSON.parse(readFileSync(new URL('../budgets.json', import.meta.url), 'utf8')).website?.ceiling ?? {}

/** The kinds of page, each held to its own ceiling: the home page, a docs page. */
export const PAGE_TYPES = ['home', 'docs']

/** A checked page's type. */
export const pageType = ({ route }) => route === '/' ? 'home' : 'docs'

/** The most initial JavaScript, gzipped, a page of each type may ship. */
export const CEILINGS = Object.fromEntries(PAGE_TYPES.map(type => [type, BUDGET[type]?.bytes ?? 0]))

/** The chunks a script imports statically: `import "./x.js"` and `from "./x.js"`, never `import("./x.js")`. */
export function staticImports(code) {
  return [...code.matchAll(/(?:\bfrom|\bimport)\s*["']\.\/([^"']+\.js)["']/g)].map(match => match[1])
}

/** The chunks a script imports on demand: `import("./x.js")`, in any quotes the minifier picks. */
export function dynamicImports(code) {
  return [...code.matchAll(/\bimport\(\s*[`"']\.\/([^`"']+\.js)[`"']\s*\)/g)].map(match => match[1])
}

/** The `<script>` and `<link>` tags of a page, as the attributes the checks read. */
function tags(html) {
  return (html.match(/<(?:script|link)\s[^>]*>/g) ?? []).map(tag => ({
    entry: tag.startsWith('<script') && tag.includes(' type="module"'),
    rel: tag.match(/\srel="([^"]+)"/)?.[1],
    as: tag.match(/\sas="([^"]+)"/)?.[1],
    url: tag.match(/\s(?:src|href)="([^"]+)"/)?.[1],
  }))
}

/** A built chunk's file name, for a URL under /_nuxt/. */
const chunkOf = url => url?.startsWith('/_nuxt/') ? url.slice('/_nuxt/'.length) : undefined

/** The module scripts a page names: its entry and its modulepreload links, never a prefetch. */
export function pageScripts(html) {
  return tags(html).filter(tag => tag.entry || tag.rel === 'modulepreload').map(tag => chunkOf(tag.url)).filter(Boolean)
}

/** The page's entry scripts. */
export function pageEntries(html) {
  return tags(html).filter(tag => tag.entry).map(tag => chunkOf(tag.url)).filter(Boolean)
}

/** The scripts a page prefetches while idle. */
export function pagePrefetches(html) {
  return tags(html).filter(tag => tag.rel === 'prefetch' && tag.as === 'script').map(tag => chunkOf(tag.url)).filter(Boolean)
}

/** A redirect Nitro prerendered for a route rule: a refresh and no script, so no app to load. */
export function isRedirect(html) {
  return /<meta\s+http-equiv="refresh"/i.test(html) && !/<script[\s>]/i.test(html)
}

/** Every prerendered HTML file under `dir` (Nitro writes `/docs/start` as `docs/start.html`). */
function htmlFiles(dir) {
  return readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry)
    if (statSync(path).isDirectory()) return htmlFiles(path)
    return entry.endsWith('.html') && !entry.endsWith('.md.html') ? [path] : []
  })
}

/** The route a prerendered file answers. */
const routeOf = (file, root) => `/${relative(root, file)}`.replace(/(?:\/index)?\.html$/, '') || '/'

/**
 * The built chunks in `dir`, each read, gzipped and followed once: `closure`
 * is the chunks given and everything they import statically, and `carries`
 * names the unwanted code a chunk holds itself.
 */
export function chunkStore(dir) {
  const code = new Map()
  const size = new Map()
  const closures = new Map()
  const exists = chunk => existsSync(join(dir, chunk))
  const read = (chunk) => {
    if (!code.has(chunk)) code.set(chunk, readFileSync(join(dir, chunk), 'utf8'))
    return code.get(chunk)
  }
  const gzipped = (chunk) => {
    if (!size.has(chunk)) size.set(chunk, gzipSync(read(chunk)).length)
    return size.get(chunk)
  }
  const reach = (start) => {
    const reached = new Set()
    const queue = [start]
    while (queue.length > 0) {
      const chunk = queue.pop()
      if (reached.has(chunk) || !exists(chunk)) continue
      reached.add(chunk)
      queue.push(...staticImports(read(chunk)))
    }
    return reached
  }
  const closure = (chunks) => {
    const seen = new Set()
    for (const start of chunks) {
      if (!closures.has(start)) closures.set(start, reach(start))
      for (const chunk of closures.get(start)) seen.add(chunk)
    }
    return seen
  }
  const carries = chunk => UNWANTED.filter(({ marker }) => read(chunk).includes(marker))
  return { read, gzipped, exists, closure, carries }
}

/** Each piece of unwanted code `chunks` hold, with the first chunk that holds it. */
function unwantedIn(chunks, store) {
  return UNWANTED.flatMap(({ what }) => {
    const chunk = [...chunks].find(name => store.carries(name).some(entry => entry.what === what))
    return chunk ? [{ what, chunk }] : []
  })
}

/** Up front: the unwanted code a page's initial chunks hold. */
function upFront(initial, store) {
  return unwantedIn(initial, store).map(({ what, chunk }) => `loads ${what} up front (_nuxt/${chunk})`)
}

/** While idle: the unwanted code a page prefetches. */
function whileIdle(html, store) {
  return pagePrefetches(html).filter(store.exists)
    .flatMap(chunk => store.carries(chunk).map(({ what }) => `prefetches ${what} (_nuxt/${chunk})`))
}

/** At mount: the unwanted code a page's own chunks import on demand. */
function atMount(own, store) {
  return own.flatMap(chunk => dynamicImports(store.read(chunk)).flatMap(target =>
    unwantedIn(store.closure([target]), store)
      .map(({ what, chunk: holder }) => `may load ${what} at mount: _nuxt/${chunk} imports _nuxt/${target} on demand (_nuxt/${holder})`)))
}

/**
 * What a prerendered page loads that it must not, and when: up front, while
 * idle, or at mount (see the top of this file). Each failure is a `{ route,
 * message }`.
 */
export function checkPage(route, html, store) {
  const entries = pageEntries(html).filter(store.exists)
  if (entries.length === 0) {
    return { route, bytes: 0, failures: [{ route, message: 'names no entry script under /_nuxt/ that the build wrote: did cdnURL or buildAssetsDir change?' }] }
  }
  const initial = store.closure(pageScripts(html))
  const app = store.closure(entries)
  const own = [...initial].filter(chunk => !app.has(chunk))
  return {
    route,
    failures: [...upFront(initial, store), ...whileIdle(html, store), ...atMount(own, store)].map(message => ({ route, message })),
    bytes: [...initial].reduce((sum, chunk) => sum + store.gzipped(chunk), 0),
  }
}

/** One line per distinct failure, with the pages it happens on. */
export function formatFailures(failures) {
  const routes = new Map()
  for (const { route, message } of failures) {
    if (!routes.has(message)) routes.set(message, new Set())
    routes.get(message).add(route)
  }
  return [...routes].map(([message, on]) => {
    const list = [...on]
    const more = list.length > 3 ? ` and ${list.length - 3} more pages` : ''
    return `✗ ${list.slice(0, 3).join(', ')}${more} ${message}`
  })
}

/** The heaviest of `results` of one page type, or an empty one. */
const heaviestOf = (results, type) => results.filter(result => pageType(result) === type).reduce((top, result) => result.bytes > top.bytes ? result : top, { route: '', bytes: 0 })

/** What budgets.json's `website` budget measures: each page type's heaviest initial JavaScript. */
export function siteBytes(results) {
  return Object.fromEntries(PAGE_TYPES.map(type => [type, { bytes: heaviestOf(results, type).bytes }]))
}

/**
 * Every prerendered page under `dir` (a built site's public folder), checked:
 * the home page and the docs. Returns the results, the heaviest page of each
 * type, and every failure, the ceilings' included.
 */
export function checkSite(dir) {
  const store = chunkStore(join(dir, '_nuxt'))
  const results = htmlFiles(dir)
    .map(file => ({ route: routeOf(file, dir), html: readFileSync(file, 'utf8') }))
    .filter(({ route, html }) => (route === '/' || route.startsWith('/docs/')) && !isRedirect(html))
    .map(({ route, html }) => checkPage(route, html, store))
  const heaviest = Object.fromEntries(PAGE_TYPES.map(type => [type, heaviestOf(results, type)]))
  const failures = results.flatMap(result => result.failures)
  if (results.length === 0) failures.push({ route: dir, message: 'holds no prerendered page: did the build prerender the docs?' })
  for (const type of PAGE_TYPES) {
    const { route, bytes } = heaviest[type]
    if (bytes > CEILINGS[type]) failures.push({ route, message: `ships ${bytes} bytes of initial JavaScript, gzipped, over the ${CEILINGS[type]} ceiling of a ${type} page` })
  }
  return { results, heaviest, failures }
}

function main() {
  if (!existsSync(join(PUBLIC, '_nuxt'))) {
    console.error(`No built site at ${PUBLIC}: run \`nuxt build website\` first.`)
    process.exit(1)
  }
  const { results, heaviest, failures } = checkSite(PUBLIC)
  console.log(`Checked ${results.length} prerendered pages. Heaviest initial JavaScript, gzipped, by page type:`)
  for (const type of PAGE_TYPES) console.log(`  ${type}: ${heaviest[type].route || 'none'} at ${(heaviest[type].bytes / 1000).toFixed(1)} kB (ceiling ${CEILINGS[type] / 1000} kB)`)
  if (failures.length > 0) {
    console.error(formatFailures(failures).join('\n'))
    process.exit(1)
  }
}

// `import.meta.main`, not a comparison with argv[1]: that one is false when
// the path is percent-encoded, on Windows, or through a symlink, and the
// check would pass by never running.
if (import.meta.main) main()
