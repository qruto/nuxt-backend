import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, posix, relative } from 'node:path'
import { emailTemplateFile, PACKAGED_EMAIL_TEMPLATES, type EmailTemplateName } from '../convex/email/templates'
import { packageDir } from '../dirs'
import { BACKEND_PAGE_DEFS, pageFile, resolvePagePath } from '../pages'
import { appConfigLoader, loadedBackendOptions } from '../diagnostics/context'
import { REGISTERED_UI, uiEntry, uiPath } from '../ui/registry'
import { installedVersion } from '../agents'
import { resolveFunctionsDir } from '../functions-dir'
import { packagedFunctions } from '../api-lock'
import { BACKEND_FILE, backendFileName, backendFileOf, readBackendFile } from '../backend-file'
import { addBackendOption, importLine, listPackagedFunctions } from '../backend-edit'
import { type Outcome, withContract } from './contract'
import { CommandFailure, refusal } from './failure'

// `nuxt-backend eject <Part|page:<key>|email:<name>>`: the packaged source
// copied into the app, stamped with the version it came from, so the app
// owns it and `upgrade` can show what changed upstream since. A part or a
// component lands in app/components/ under its own name (a same-named app
// component replaces the packaged one everywhere), a page at its path in
// app/pages/ (the one nuxt.config's `pages` gives it), an email in emails/ of the functions directory (backend/,
// or the one convex.json names), added to `defineBackend({ email: { templates } })` in backend.ts.
// `eject api` copies no file: it turns backend.ts's star into the list of the functions it exports.

/** The stamp an ejected file starts with: which packaged source, at which version. */
const STAMP = /nuxt-backend eject: ([^@\s]+)@([\w.+-]+)/

/** One thing `eject` can copy. */
export interface Ejectable {
  /** What `eject` takes: `PricingPlanCard`, `page:pricing`, `email:invite`. */
  target: string
  kind: 'part' | 'component' | 'page' | 'email'
  /**
   * Each file: its packaged source, relative to the package's root, and
   * where it lands, relative to the app's. A `shared` one is a stylesheet
   * several copies load (the admin family's): written once, and kept when
   * the app already has it.
   */
  files: Array<{ source: string, destination: string, shared?: true }>
}

/** The admin family's stylesheet, which every admin file that renders a `data-admin` hook loads beside it. */
const ADMIN_STYLESHEET = 'src/runtime/auth/components/admin/admin.css'

/** Where an app keeps its components and pages: `app/` (Nuxt 4) when it has one. */
function srcDir(rootDir: string): string {
  return existsSync(join(rootDir, 'app')) ? 'app' : '.'
}

/** A packaged `.vue` or `.css` file's source: the shipped source, else the build's copy. */
function packaged(path: string): string | undefined {
  for (const candidate of [join(packageDir, path), join(packageDir, path.replace(/^src\//, 'dist/'))]) {
    if (existsSync(candidate)) return candidate
  }
  return undefined
}

/** The file an app's page at `path` has; `undefined` for a path no file name gives. */
function pageDestination(rootDir: string, path: string): string | undefined {
  const file = pageFile(path)
  return file && posix.join(srcDir(rootDir), 'pages', `${file}.vue`)
}

/** Everything `eject` can copy, in the order `--list` prints it, each page at its default path. */
export function ejectables(rootDir: string): Ejectable[] {
  const app = srcDir(rootDir)
  const components = REGISTERED_UI.map((entry): Ejectable => {
    const base = `src/runtime/${uiPath(entry)}`
    const files: Ejectable['files'] = [{ source: `${base}.vue`, destination: posix.join(app, 'components', `${entry.name}.vue`) }]
    if (packaged(`${base}.css`)) files.push({ source: `${base}.css`, destination: posix.join(app, 'components', `${entry.name}.css`) })
    const vue = packaged(`${base}.vue`)
    if (vue && readFileSync(vue, 'utf8').includes('<style src="./admin.css">')) files.push({ source: ADMIN_STYLESHEET, destination: posix.join(app, 'components', 'admin.css'), shared: true })
    return { target: entry.name, kind: entry.kind === 'part' ? 'part' : 'component', files }
  })
  const pages = BACKEND_PAGE_DEFS.map((def): Ejectable => ({
    target: `page:${def.key}`,
    kind: 'page',
    files: [{ source: `src/runtime/pages/${def.file}.vue`, destination: pageDestination(rootDir, def.defaultPath)! }],
  }))
  const emails = (Object.keys(PACKAGED_EMAIL_TEMPLATES) as EmailTemplateName[]).map((name): Ejectable => ({
    target: `email:${name}`,
    kind: 'email',
    files: [{ source: `src/convex/email/emails/${emailTemplateFile(name)}`, destination: posix.join(resolveFunctionsDir(rootDir), 'emails', emailTemplateFile(name)) }],
  }))
  return [...components, ...pages, ...emails]
}

/** The edit distance between two names. */
function distance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, index) => index)
  for (let i = 1; i <= a.length; i++) {
    let previous = row[0]!
    row[0] = i
    for (let j = 1; j <= b.length; j++) {
      const current = row[j]!
      row[j] = Math.min(row[j]! + 1, row[j - 1]! + 1, previous + (a[i - 1] === b[j - 1] ? 0 : 1))
      previous = current
    }
  }
  return row[b.length]!
}

/** The names closest to an unknown one, nearest first: those that contain it or that it contains, and those a few edits away. */
export function closeMatches(target: string, names: readonly string[]): string[] {
  const wanted = target.toLowerCase()
  const bare = (name: string) => name.toLowerCase().replace(/^\w+:/, '')
  const near = (name: string) => bare(name).includes(wanted) || wanted.includes(bare(name)) || distance(wanted, bare(name)) <= Math.ceil(wanted.length / 3)
  return names.filter(near).sort((a, b) => distance(wanted, bare(a)) - distance(wanted, bare(b))).slice(0, 3)
}

/**
 * A packaged `.vue` file's imports as an app's copy reads them: the part
 * types and the accessibility helpers by their aliases (`#backend/parts`,
 * `#backend/a11y`), and every other file of the package's runtime through
 * `#backend/runtime`, which the module points at it. A stylesheet it loads
 * (`<style src>`) is read the same way, but for those copied beside it,
 * named in `beside`.
 */
export function rewriteImports(text: string, source: string, beside: readonly string[] = []): string {
  const from = posix.dirname(source.replace(/^src\/runtime\//, ''))
  const runtime = (specifier: string) => posix.normalize(posix.join(from, specifier))
  return text
    .replace(/from '(\.{1,2}\/[^']+)'/g, (match, specifier: string) => {
      const target = runtime(specifier)
      if (target === 'parts') return 'from \'#backend/parts\''
      if (target === 'core/a11y') return 'from \'#backend/a11y\''
      return `from '#backend/runtime/${target}'`
    })
    .replace(/<style src="(\.{1,2}\/[^"]+)"/g, (match, specifier: string) => beside.some(file => posix.basename(file) === posix.basename(specifier))
      ? match
      : `<style src="#backend/runtime/${runtime(specifier)}"`)
}

/** The `definePageMeta` a packaged page's copy needs: the guard the module puts on its own page. */
function pageMeta(key: string): string | null {
  const def = BACKEND_PAGE_DEFS.find(entry => entry.key === key)!
  if (!def.auth) return null
  const rules = def.access ? `{ ${Object.entries(def.access).map(([key, value]) => `${key}: ${JSON.stringify(value).replace(/"/g, '\'')}`).join(', ')} }` : 'true'
  return `definePageMeta({ auth: ${rules} })`
}

/**
 * A packaged email's copy: its own source (src/convex/email/emails/), the blocks
 * and words as the package writes them, stamped, its imports on
 * `nuxt-backend/email`, which exports every type and helper it reads.
 */
function emailCopy(name: EmailTemplateName, text: string, stamp: string, listedIn: string): string {
  const source = text.replace(/from '\.\.\/(?:templates|helpers)\.js'/g, 'from \'nuxt-backend/email\'')
  return [
    `// ${stamp}`,
    `// Sent in place of the packaged \`${name}\` email: ${listedIn}.`,
    source,
  ].join('\n')
}

/** The module an ejected email is imported from in backend.ts. */
const emailModule = (name: string): string => `./emails/${emailTemplateFile(name as EmailTemplateName).replace(/\.ts$/, '')}`

/** The import of an ejected email in backend.ts. */
const templateImport = (name: string) => ({ name, from: emailModule(name), named: true })

/**
 * List an ejected email in `defineBackend({ email: { templates } })` of backend.ts's text.
 * `false` when the file has a shape this cannot edit safely: the
 * caller then names the line to add.
 */
export function addEmailTemplate(text: string, name: string): Promise<string | false> {
  return addBackendOption(text, { path: ['email', 'templates'], key: name, text: name }, [templateImport(name)])
}

/** What `eject` wrote, or would write. */
export interface EjectReport {
  /** What was ejected, as `--list` names it. */
  target: string
  /** The package's version, stamped in each file. */
  version: string
  /** The files, relative to the app's root. */
  written: string[]
  /** A step left to do by hand: the email template to add when `backend.ts` has a shape `eject` does not edit. */
  todo?: string
}

/** Writes a file of the app's, recording what it wrote. */
type Write = (destination: string, text: string) => void

/** Copy an email template: its override file, and its place in `defineBackend({ email: { templates } })`; the step left when `backend.ts` has a shape this cannot edit. */
async function copyEmail(rootDir: string, found: Ejectable, stamp: string, write: Write): Promise<string | undefined> {
  const name = found.target.slice('email:'.length) as EmailTemplateName
  const file = found.files[0]!
  const source = packaged(file.source)
  if (!source) throw new CommandFailure({ code: 'source-missing', message: `The installed nuxt-backend ships no ${file.source}: reinstall it, then eject again.` })
  const call = '`defineBackend({ email: { templates } })`'
  const emailPath = posix.join(resolveFunctionsDir(rootDir), BACKEND_FILE)
  write(file.destination, emailCopy(name, readFileSync(source, 'utf8'), stamp, `../${posix.basename(emailPath)} lists it in ${call}`))
  const emailFile = join(rootDir, emailPath)
  const before = existsSync(emailFile) ? readFileSync(emailFile, 'utf8') : undefined
  const edited = before === undefined ? false : await addEmailTemplate(before, name)
  if (edited === false) return `Add \`${name}\` to ${call} in ${emailPath}: \`${importLine(templateImport(name))}\`.`
  if (edited !== before) write(emailPath, edited)
  return undefined
}

/** A packaged `.vue` file as the app's copy holds it: stamped, its imports on the package's aliases, and a page with its guard. Its `<style src>` names the stylesheets copied beside it. */
function vueCopy(found: Ejectable, source: string, text: string, stamp: string): string {
  const beside = found.files.filter(other => other.source.endsWith('.css')).map(other => other.destination)
  let copy = `<!-- ${stamp} -->\n${rewriteImports(text, source, beside)}`
  const meta = found.kind === 'page' ? pageMeta(found.target.slice('page:'.length)) : null
  if (meta) copy = copy.replace(/\ndefineOptions\(/, `\n${meta}\ndefineOptions(`)
  return copy
}

/** The ejectable a target names, or the error that names the close matches. */
function find(rootDir: string, target: string): Ejectable {
  const all = ejectables(rootDir)
  const found = all.find(entry => entry.target === target) ?? all.find(entry => entry.target.toLowerCase() === target.toLowerCase())
  if (found) return found
  const matches = closeMatches(target, [...all.map(entry => entry.target), 'api'])
  throw refusal(`\`${target}\` is no part, page or email to eject.${matches.length ? ` Did you mean ${matches.map(name => `\`${name}\``).join(', ')}?` : ''} \`npx nuxt-backend eject --list\` prints them all.`)
}

/** A page where nuxt.config puts it: `backend.pages.<key>` moves it. Any other target as it is. */
async function placed(rootDir: string, found: Ejectable): Promise<Ejectable> {
  if (found.kind !== 'page') return found
  const key = BACKEND_PAGE_DEFS.find(def => `page:${def.key}` === found.target)!.key
  const options = await loadedBackendOptions(appConfigLoader(rootDir))
  if (!options) throw refusal(`no nuxt.config loaded here, and it says where \`${found.target}\` is. Run this in the app's folder, or fix the error \`npx nuxt prepare\` prints, then eject again.`)
  const path = resolvePagePath(options.pages, key)
  const destination = pageDestination(rootDir, path)
  if (!destination) throw refusal(`No page file name gives the path \`pages.${key}\` sets, \`${path}\`. Give the page a path with plain parameters, then eject again.`)
  return { ...found, files: found.files.map(file => ({ ...file, destination })) }
}

/**
 * `eject api`: every packaged function exported by name, in place of the
 * star, so the app adds a function to its API by adding its name. A name
 * backend.ts exports itself stays the app's, as it did over the star.
 */
async function ejectApi(rootDir: string, write: Write): Promise<void> {
  const name = backendFileName(rootDir)
  const file = await readBackendFile(rootDir)
  if (!file) throw refusal(`There is no ${name} to edit.`, { fix: 'npx nuxt-backend init' })
  if ('unreadable' in file) throw refusal(`Could not read ${name}: ${file.unreadable}.`)
  const own = new Set([...file.exports, ...file.listed.map(entry => entry.name)])
  const edited = await listPackagedFunctions(readFileSync(join(rootDir, name), 'utf8'), packagedFunctions().map(entry => entry.name).filter(entry => !own.has(entry)))
  if (edited === false) throw refusal(`${name} has no \`export * from 'nuxt-backend/api'\`: it lists its functions already.`)
  write(name, edited)
}

/** Copy one packaged part, component, page or email into the app at `rootDir`; a dry run only names the files. Refused: an unknown target, a file in the way. */
export async function eject(rootDir: string, target: string, options: { force?: boolean, dryRun?: boolean } = {}): Promise<EjectReport> {
  const version = installedVersion(rootDir)
  const written: string[] = []
  const write: Write = (destination, text) => {
    written.push(destination)
    if (options.dryRun) return
    mkdirSync(dirname(join(rootDir, destination)), { recursive: true })
    writeFileSync(join(rootDir, destination), text)
  }
  if (target === 'api') {
    await ejectApi(rootDir, write)
    return { target, version, written }
  }
  const found = await placed(rootDir, find(rootDir, target))
  const stamp = `nuxt-backend eject: ${found.target}@${version}`
  const taken = found.files.filter(file => !file.shared && existsSync(join(rootDir, file.destination)))
  if (taken.length && !options.force) throw refusal(`${taken.map(file => file.destination).join(' and ')} already exists: pass --force to overwrite it.`)

  if (found.kind === 'email') {
    const todo = await copyEmail(rootDir, found, stamp, write)
    return { target: found.target, version, written, ...(todo ? { todo } : {}) }
  }
  for (const file of found.files) {
    // The admin family's rules, once: an earlier copy wrote them, and the app may have changed them since.
    if (file.shared && existsSync(join(rootDir, file.destination))) continue
    const source = packaged(file.source)
    if (!source) throw new CommandFailure({ code: 'source-missing', message: `The installed nuxt-backend ships no ${file.source}: reinstall it, then eject again.` })
    const text = readFileSync(source, 'utf8')
    write(file.destination, file.source.endsWith('.css') ? `/* ${stamp} */\n${text}` : vueCopy(found, file.source, text, stamp))
  }
  return { target: found.target, version, written }
}

/** A file an app ejected: what it was, from which version, and where it is. */
export interface EjectedFile {
  target: string
  version: string
  /** The file, relative to the app's root. */
  file: string
}

/** Every ejected file in the app at `rootDir`, by the stamp it starts with. */
export function ejectedFiles(rootDir: string): EjectedFile[] {
  const app = srcDir(rootDir)
  const dirs = [posix.join(app, 'components'), posix.join(app, 'pages'), posix.join(resolveFunctionsDir(rootDir), 'emails')]
  const found: EjectedFile[] = []
  const walk = (dir: string) => {
    const absolute = join(rootDir, dir)
    if (!existsSync(absolute)) return
    for (const entry of readdirSync(absolute, { withFileTypes: true })) {
      const path = posix.join(dir, entry.name)
      if (entry.isDirectory()) walk(path)
      else if (/\.(?:vue|css|ts)$/.test(entry.name)) {
        const head = readFileSync(join(rootDir, path), 'utf8').slice(0, 200)
        const stamp = head.match(STAMP)
        if (stamp) found.push({ target: stamp[1]!, version: stamp[2]!, file: path })
      }
    }
  }
  for (const dir of dirs) walk(dir)
  return found
}

/** The packaged source of one ejected file, as a version shipped it: what `upgrade` diffs. */
export type PackagedSource = (version: string, path: string) => Promise<string | undefined>

/** A packaged file at a version: the installed package's own, else the copy the npm CDN serves. */
export function packagedSource(installed: string, fetcher: typeof fetch = fetch): PackagedSource {
  return async (version, path) => {
    if (version === installed) {
      const local = packaged(path)
      return local ? readFileSync(local, 'utf8') : undefined
    }
    try {
      const response = await fetcher(`https://cdn.jsdelivr.net/npm/nuxt-backend@${encodeURIComponent(version)}/${path}`)
      return response.ok ? await response.text() : undefined
    }
    catch {
      return undefined
    }
  }
}

/** The packaged source an ejected file came from, relative to the package's root; `undefined` for a target this version no longer ships. */
export function sourceOf(rootDir: string, ejected: EjectedFile): string | undefined {
  const entry = ejectables(rootDir).find(candidate => candidate.target === ejected.target)
  if (!entry) return undefined
  // By the file's name first: an admin part's copy has its own stylesheet and the family's.
  const named = entry.files.find(file => posix.basename(file.destination) === posix.basename(ejected.file))
  if (named) return named.source
  const extension = posix.extname(ejected.file)
  return entry.files.find(file => !file.shared && posix.extname(file.source) === extension)?.source
}

/** The part or component an ejected target names, for a message: `undefined` when this version has none by that name. */
export function stillShipped(target: string): boolean {
  if (target.startsWith('page:')) return BACKEND_PAGE_DEFS.some(def => `page:${def.key}` === target)
  if (target.startsWith('email:')) return target.slice('email:'.length) in PACKAGED_EMAIL_TEMPLATES
  return uiEntry(target) !== undefined
}

/** The ejected file's path for a message, relative to the current directory. */
const shown = (rootDir: string, file: string) => relative(process.cwd(), join(rootDir, file)) || file

/** One thing `eject --list` names. */
interface EjectTarget {
  /** What `eject` takes: `PricingPlanCard`, `page:pricing`, `email:invite`, `api`. */
  target: string
  kind: Ejectable['kind'] | 'api'
  /** Whether the app holds its own copy, or for `api` its own list. */
  ejected: boolean
}

/** Every target, with whether the app owns it already. */
async function listTargets(rootDir: string): Promise<Outcome<EjectTarget[]>> {
  const file = await backendFileOf(rootDir)
  const ejected = new Set(ejectedFiles(rootDir).map(file => file.target))
  const data: EjectTarget[] = [
    ...ejectables(rootDir).map(({ target, kind }) => ({ target, kind, ejected: ejected.has(target) })),
    { target: 'api', kind: 'api', ejected: file !== null && !file.star && file.listed.length > 0 },
  ]
  return { data, lines: data.map(entry => `${entry.ejected ? '✓' : ' '} ${entry.target.padEnd(28)} ${entry.kind}`) }
}

export const ejectCommand = withContract('eject', {
  sideEffects: ['writes project files'],
  byFlag: { '--list': ['reads only'] },
  data: '`{ target, version, written, todo? }`. `written` lists the files it wrote, each stamped with `version`. With `--list`, `data` is `[{ target, kind, ejected }]`',
  exitCodes: {
    0: 'the source was copied',
    2: 'no target or an unknown one, a file in the way without `--force`, or no page file that gives the path nuxt.config sets',
  },
}, {
  meta: { name: 'eject', description: 'Copy a part\'s, a page\'s or an email\'s packaged source into the app, stamped with its version, so the app owns it; api lists the packaged functions backend.ts exports, by name' },
  args: {
    'target': { type: 'positional', description: 'A part or a component (`PricingPlanCard`), `page:<key>`, `email:<name>`, or `api`: backend.ts\'s star as the list of the functions it exports', required: false },
    'list': { type: 'boolean', description: 'Print every name it can eject, and change nothing', default: false },
    'force': { type: 'boolean', description: 'Overwrite a file of that name already in the app', default: false },
    'dry-run': { type: 'boolean', description: 'Name the files it would write, and write none', default: false },
  },
  async run({ args, rootDir, dryRun }): Promise<Outcome<EjectReport | EjectTarget[]>> {
    if (args.list) return listTargets(rootDir)
    if (!args.target) throw refusal('name what to eject: a part or a component, page:<key>, email:<name> or api.', { code: 'usage', fix: 'npx nuxt-backend eject --list' })
    const data = await eject(rootDir, args.target, { force: args.force, dryRun })
    return {
      data,
      lines: [
        ...data.written.map(file => `${dryRun ? '→' : '✔'} ${shown(rootDir, file).padEnd(40)} from nuxt-backend ${data.version}`),
        ...data.todo ? [`  ↳ ${data.todo}`] : [],
      ],
    }
  },
})
