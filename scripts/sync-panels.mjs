#!/usr/bin/env node
// Copies Panels (templates/panels) into the docs site, one way.
//
//   node scripts/sync-panels.mjs          write the synced files
//   node scripts/sync-panels.mjs --check  fail on any drift (CI)
//
// The site is the public demo of the Panels template: the same pages, the
// same components and the same backend, served under /playground. The
// template is a Nuxt 4 app (`app/` + `backend/`); the site keeps the flat
// layout (pages/, components/ … at its root), so `app/<x>` lands at
// `website/<x>` and `backend/<x>` at `website/backend/<x>`, byte for byte,
// with eight exceptions:
//
// - `app/layouts/default.vue` becomes `layouts/panels.vue`: the site's
//   default layout is the docs', and its nuxt.config gives every
//   /playground route the Panels layout. Its menu also links to the
//   writers' room (`pages/playground/writers-room.vue`), the site's own page;
// - `app/pages/index.vue` becomes `pages/playground/index.vue`, the landing;
//   the other pages keep their paths and the site's `pages:extend` hook
//   mounts them under /playground (website/shared/panels.ts);
// - `backend/routes.ts` says `base = '/playground'`, where the site mounts
//   the pages, so the links the backend writes open there;
// - `backend/convex.config.ts` also mounts the components the site's own
//   files need: the sharded counter the docs demos' counter
//   (`backend/counter.ts`) and the vote (`backend/votes.ts`) count with, and
//   the agent, RAG and streaming components of the writers' room
//   (`backend/helper.ts`, `library.ts`, `script.ts`);
// - `backend/billing.catalog.ts` also gives each plan its `notes` quota, how
//   many notes the writers' room's library keeps;
// - `backend/http.ts` also imports the writers' room's script, so the route
//   that writes a stream knows it, and drops its `managed` line, as an app
//   that edits the file does;
// - `backend/jobs.ts` also imports the try kit's prepared models
//   (`backend/tryModels.ts`, the site's own), which draw on its local
//   deployment when that has no AI gateway key;
// - `backend/backend.ts` also names those counters among an account's data,
//   so its export lists them and its erasure deletes them, and says how many
//   votes an idea takes (`backend/votes.ts`).
//
// What only the template has (its config, its root component, its
// stylesheet, its tests) is never copied; what only the site has (its
// config, its docs pages, the docs demos' counter, the writers' room, the try
// kit, codegen) is never written nor removed. In the folders the sync owns (backend/, pages/,
// layouts/) every other file is stale and removed; components/ is shared
// with the docs, so a component Panels drops is not found there.
//
// Edit Panels in templates/panels, then run `pnpm panels:sync`.

import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
export const SOURCE = join(root, 'templates/panels')
export const TARGET = join(root, 'website')

/** Where the site mounts Panels' pages; the site's copy of backend/routes.ts says it. */
export const BASE = '/playground'

/** The line of backend/routes.ts that says where the pages are mounted, as the template has it. */
export const BASE_LINE = 'export const base = \'\''

/** The template's folders that are copied: `app/` to the site's root, `backend/` to its backend. */
const FOLDERS = [
  { from: 'app', to: '' },
  { from: 'backend', to: 'backend' },
]

/** Template files moved on the way (template-relative → site-relative). */
export const RENAMED = {
  'app/layouts/default.vue': 'layouts/panels.vue',
  'app/pages/index.vue': 'pages/playground/index.vue',
}

/** Template-only, never copied: the app's frame and config, its stylesheet, tests and billing ids. */
export const TEMPLATE_ONLY = [
  /^app\/app\.vue$/,
  /^app\/app\.config\.ts$/,
  /^app\/error\.vue$/,
  /^app\/assets\//,
  // The catalog's ids for the template's own Polar organization; the site
  // syncs its own (`billing sync`), and owns the file.
  /^backend\/billing\.generated\.ts$/,
  // The paths, brand and labels, which the module writes from each app's
  // nuxt.config and app.config.
  /^backend\/config\.generated\.ts$/,
  // Tests run against the template (vitest.config.ts there); the site has no
  // runner for them, and Convex would push nothing from them anyway.
  /\.test\.ts$/,
]

/**
 * Site files the sync never writes nor removes. Its config and its own
 * pages, the docs demos' counter (`::demo-counter`), the writers' room (its
 * page, chat, library, script and vote, and the rules they share), the
 * try kit's seeding functions and prepared models, and what is generated for
 * the site's own deployment and config (codegen, the billing ids, the config
 * the module writes from its nuxt.config and app.config). components/ is the docs' too: only the files Panels has
 * are written there.
 */
export const OWNED = [
  /^nuxt\.config\.ts$/,
  /^app\.config\.ts$/,
  /^pages\/login\.vue$/,
  /^pages\/\[\[lang\]\]\//,
  /^pages\/playground\/(offline|writers-room)\.vue$/,
  /^middleware\/playground-offline\.global\.ts$/,
  /^backend\/_generated\//,
  /^backend\/tsconfig\.json$/,
  /^backend\/counter\.ts$/,
  /^backend\/(helper|library|script|votes|writersRoom)\.ts$/,
  /^backend\/personas\.ts$/,
  /^backend\/tryLocal\.ts$/,
  /^backend\/tryModels\.ts$/,
  /^backend\/billing\.generated\.ts$/,
  /^backend\/config\.generated\.ts$/,
]

/** The site's folders the sync owns: a file there that is neither synced nor owned is stale. */
const MANAGED = ['backend', 'pages', 'layouts']

/** Folders a walk skips: tooling output and codegen. */
const IGNORED_DIRS = new Set(['node_modules', '.nuxt', '.output', '.data', '.convex', '_generated'])

const toPosix = path => path.split('\\').join('/')
const isOwned = file => OWNED.some(pattern => pattern.test(file))

function walkDir(dir, base = dir) {
  if (!existsSync(dir)) return []
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (IGNORED_DIRS.has(entry.name)) return []
    const path = join(dir, entry.name)
    return entry.isDirectory() ? walkDir(path, base) : [toPosix(relative(base, path))]
  })
}

/** A template file's place on the site (site-relative), or `null` when it is not copied. */
export function targetOf(file) {
  if (TEMPLATE_ONLY.some(pattern => pattern.test(file))) return null
  if (file in RENAMED) return RENAMED[file]
  const folder = FOLDERS.find(({ from }) => file.startsWith(`${from}/`))
  if (!folder) return null
  const rest = file.slice(folder.from.length + 1)
  return folder.to ? `${folder.to}/${rest}` : rest
}

/** Where `line` stands in a template file, which must hold it exactly once. */
function lineAt(lines, line, file) {
  const at = lines.indexOf(line)
  if (at === -1 || lines.lastIndexOf(line) !== at) throw new Error(`templates/panels/${file} must say \`${line.trim()}\` on one line of its own`)
  return at
}

/** The site's backend/routes.ts: the template's, mounted under {@link BASE}. */
export function mountRoutes(text) {
  const lines = text.split('\n')
  lines[lineAt(lines, BASE_LINE, 'backend/routes.ts')] = `export const base = '${BASE}'`
  return lines.join('\n')
}

/** What the site's backend/jobs.ts imports beside the template's: the try kit's prepared models, for drawing without a key. */
export const SITE_MODELS = 'import \'./tryModels\''

/** The site's backend/jobs.ts: the template's, with {@link SITE_MODELS} after its last import. */
export function addTryModels(text) {
  const lines = text.split('\n')
  const lastImport = lines.findLastIndex(line => line.startsWith('import '))
  if (lastImport === -1) throw new Error('templates/panels/backend/jobs.ts must import something')
  lines.splice(lastImport + 1, 0, SITE_MODELS)
  return lines.join('\n')
}

/**
 * The components the site mounts beside Panels' own: the sharded counter its
 * docs demos' counter and its vote count with, and what the writers' room's
 * chat, library and script need.
 */
export const SITE_MOUNTS = [
  { local: 'shardedCounter', from: '@convex-dev/sharded-counter/convex.config' },
  { local: 'agent', from: '@convex-dev/agent/convex.config' },
  { local: 'rag', from: '@convex-dev/rag/convex.config' },
  { local: 'persistentTextStreaming', from: '@convex-dev/persistent-text-streaming/convex.config' },
]

/** The site's backend/convex.config.ts: the template's, with {@link SITE_MOUNTS} imported after its last import and used after its last mount. */
export function mountSiteComponents(text) {
  const lines = text.split('\n')
  const lastIndex = pattern => lines.findLastIndex(line => pattern.test(line))
  const imported = lastIndex(/^import /)
  const used = lastIndex(/^app\.use\(/)
  if (imported === -1 || used === -1) throw new Error('templates/panels/backend/convex.config.ts must import its components and mount them with app.use(…), one a line')
  lines.splice(used + 1, 0, ...SITE_MOUNTS.map(({ local }) => `app.use(${local})`))
  lines.splice(imported + 1, 0, ...SITE_MOUNTS.map(({ local, from }) => `import ${local} from '${from}'`))
  return lines.join('\n')
}

/** What the site's backend/backend.ts adds to `account.sources`: the docs demos' counters (backend/counter.ts). */
export const SITE_SOURCE = `      counters: {
        description: 'The counters the account moved on the docs pages.',
        export: internal.counter.exportFor,
        forget: internal.counter.forgetFor,
      },`

/** The rate limit the site's backend/backend.ts adds: how many votes one idea takes from everyone together (backend/votes.ts). */
export const SITE_LIMIT = `  // How many votes one idea takes from everyone together (votes.ts).
  limits: { vote: { kind: 'token bucket', rate: 60, period: 60 * 1000 } },`

/** The site's backend/backend.ts: the template's, with {@link SITE_LIMIT} after its generated config and {@link SITE_SOURCE} first among the account's sources. */
export function addSiteKeys(text) {
  const lines = text.split('\n')
  lines.splice(lineAt(lines, '  ...config,', 'backend/backend.ts') + 1, 0, SITE_LIMIT)
  lines.splice(lineAt(lines, '    sources: {', 'backend/backend.ts') + 1, 0, SITE_SOURCE)
  return lines.join('\n')
}

/** What the site's backend/billing.catalog.ts adds, each after a line of the template's: how many notes a plan keeps in the writers' room's library. */
export const SITE_QUOTAS = [
  { after: '  meters: { credits: {} },', line: '  quotas: { notes: { description: \'notes\' } },' },
  { after: '      credits: { meter: \'credits\', units: 30 },', line: '      quotas: { notes: 3 },' },
  { after: '      features: [\'priority_queue\'],', line: '      quotas: { notes: \'unlimited\' },' },
]

/** The site's backend/billing.catalog.ts: the template's, with {@link SITE_QUOTAS}. */
export function addNotesQuota(text) {
  const lines = text.split('\n')
  for (const { after, line } of SITE_QUOTAS) lines.splice(lineAt(lines, after, 'backend/billing.catalog.ts') + 1, 0, line)
  return lines.join('\n')
}

/** What the site's backend/http.ts imports beside the template's: the writers' room's stream, which the `/ai/stream` route finds only once its file is loaded. */
export const SITE_STREAM = 'import \'./script\''

/** The site's backend/http.ts: the template's without its `managed` line, as the site changes the file, and with {@link SITE_STREAM} after its import of the backend. */
export function addStream(text) {
  const lines = text.split('\n')
  if (!lines[0].startsWith('// nuxt-backend: managed')) throw new Error('templates/panels/backend/http.ts must open with its `managed` line')
  lines.splice(lineAt(lines, 'import \'./backend\'', 'backend/http.ts') + 1, 0, SITE_STREAM)
  return lines.slice(1).join('\n')
}

/** What the menu of the site's layouts/panels.vue links to beside the template's pages: the writers' room, the site's own. */
export const SITE_LINK = `      <NuxtLink :to="{ name: 'writers-room' }">
        Writers' room
      </NuxtLink>`

/** The site's layouts/panels.vue: the template's default layout, with {@link SITE_LINK} after the first link of its menu. */
export function addRoomLink(text) {
  const lines = text.split('\n')
  const menu = lineAt(lines, '    <template #nav>', 'app/layouts/default.vue')
  const first = lines.indexOf('      </NuxtLink>', menu)
  if (first === -1) throw new Error('templates/panels/app/layouts/default.vue must link to a page from its menu')
  lines.splice(first + 1, 0, SITE_LINK)
  return lines.join('\n')
}

/** The template files the site's copy changes, each with how. */
const SITE_EDITS = {
  'app/layouts/default.vue': addRoomLink,
  'backend/backend.ts': addSiteKeys,
  'backend/routes.ts': mountRoutes,
  'backend/convex.config.ts': mountSiteComponents,
  'backend/billing.catalog.ts': addNotesQuota,
  'backend/http.ts': addStream,
  'backend/jobs.ts': addTryModels,
}

/** Every synced site path → the content it must have. */
export function expected() {
  const files = FOLDERS.flatMap(({ from }) => walkDir(join(SOURCE, from)).map(file => `${from}/${file}`)).sort()
  const want = new Map()
  for (const file of files) {
    const target = targetOf(file)
    if (!target) continue
    if (isOwned(target)) throw new Error(`templates/panels/${file} would overwrite website/${target}, which the site owns`)
    if (want.has(target)) throw new Error(`two template files land on website/${target}`)
    const text = readFileSync(join(SOURCE, file), 'utf8')
    want.set(target, SITE_EDITS[file]?.(text) ?? text)
  }
  return want
}

/**
 * A file's text, or `undefined` when it does not exist. One read instead of an
 * exists-then-read pair, so nothing can change between the two.
 */
function readIfExists(path) {
  try {
    return readFileSync(path, 'utf8')
  }
  catch (error) {
    if (error.code === 'ENOENT') return undefined
    throw error
  }
}

/** Differences between the site and the template: missing, changed, and stale files. */
export function drift() {
  const want = expected()
  const missing = []
  const changed = []
  for (const [file, content] of want) {
    const current = readIfExists(join(TARGET, file))
    if (current === undefined) missing.push(file)
    else if (current !== content) changed.push(file)
  }
  const stale = MANAGED
    .flatMap(folder => walkDir(join(TARGET, folder)).map(file => `${folder}/${file}`))
    .filter(file => !want.has(file) && !isOwned(file))
    .sort()
  return { missing, changed, stale }
}

function write() {
  const want = expected()
  let written = 0
  for (const [file, content] of want) {
    const target = join(TARGET, file)
    if (readIfExists(target) === content) continue
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, content)
    written++
  }
  const { stale } = drift()
  for (const file of stale) rmSync(join(TARGET, file))
  console.log(`[panels] ${want.size} synced files: ${written} written, ${stale.length} removed`)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--check')) {
    const { missing, changed, stale } = drift()
    const problems = [
      ...missing.map(file => `missing  ${file}`),
      ...changed.map(file => `changed  ${file}`),
      ...stale.map(file => `stale    ${file} (not in templates/panels and not the site's own)`),
    ]
    if (problems.length) {
      console.error(`website/ drifted from templates/panels:\n  ${problems.join('\n  ')}\nRun \`pnpm panels:sync\`.`)
      process.exit(1)
    }
    console.log('[panels] website/ in step with templates/panels')
  }
  else {
    write()
  }
}
