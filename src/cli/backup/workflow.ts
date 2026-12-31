import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, relative, sep } from 'node:path'
import { readEnvFiles } from '../../deployment'
import { withLocalEnv } from '../../env-push'
import { readTextIfPresent } from '../../source-text'
import { execBinary, lockfileOf, type PackageManager, packageManagerOf } from '../deploy/package-manager'
import { quoted } from '../contract'
import type { Failure } from '../failure'
import { newPrivateKey, PRIVATE_KEY_NAME, PUBLIC_KEYS_FILE, publicKeyOf, readPublicKeys } from './keys'

// What `backup init` writes: the workflow that makes a copy each week, the
// key pair the copies are encrypted with, and the lines that keep a copy and
// the private key out of git.

/** The actions the workflow uses, each at the commit of a release: a tag can be moved to other code. */
const ACTIONS = {
  checkout: 'actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1',
  node: 'actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce # v7.2.0',
  bun: 'oven-sh/setup-bun@0c5077e51419868618aeaa5fe8019c62421857d6 # v2.2.0',
  upload: 'actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9 # v7.0.2',
} as const

/** What the workflow depends on in the app. */
interface WorkflowOptions {
  manager: PackageManager
  /** Whether Yarn is version 2 or later, whose install takes other flags. */
  berry: boolean
  /** The app's folder in the repository, with forward slashes; empty at its root. */
  folder: string
  /** Whether a copy holds the files people uploaded. */
  files: boolean
  /** Whether production is a self-hosted backend, which has an admin key and no deploy key. */
  selfHosted: boolean
}

/** Install what the lockfile says and nothing else: no package runs code of its own on the machine that holds the deploy key. */
function installCommand({ manager, berry }: Pick<WorkflowOptions, 'manager' | 'berry'>): string {
  switch (manager) {
    case 'pnpm': return 'pnpm install --frozen-lockfile --ignore-scripts'
    case 'yarn': return berry ? 'yarn install --immutable --mode=skip-build' : 'yarn install --frozen-lockfile --ignore-scripts'
    case 'bun': return 'bun install --frozen-lockfile --ignore-scripts'
    default: return 'npm ci --ignore-scripts'
  }
}

/** The step that brings the package manager: Node brings npm, and Corepack the version of pnpm or Yarn the app pins. */
function managerStep(manager: PackageManager): string {
  if (manager === 'npm') return ''
  return manager === 'bun' ? `      - uses: ${ACTIONS.bun}\n` : '      - run: corepack enable\n'
}

/** The secrets of the repository the copy is made with, each as the env name Convex reads. */
function secretsOf(selfHosted: boolean): ReadonlyArray<readonly [name: string, secret: string]> {
  return selfHosted ? [['CONVEX_SELF_HOSTED_URL', 'BACKUP_BACKEND_URL'], ['CONVEX_SELF_HOSTED_ADMIN_KEY', 'BACKUP_ADMIN_KEY']] : [['CONVEX_DEPLOY_KEY', 'BACKUP_DEPLOY_KEY']]
}

/** The workflow's text. */
function renderWorkflow(options: WorkflowOptions): string {
  const { manager, folder, files, selfHosted } = options
  return `# Written by \`npx nuxt-backend backup init\`, and yours to edit.
# Each week it exports production's data, encrypts it with the public keys in
# ${folder ? `${folder}/` : ''}${PUBLIC_KEYS_FILE}, and keeps the encrypted file on the run's page for five weeks.
# Nothing here can open a copy: that takes the private key, which stays with you.
# https://nuxt-backend.dev/docs/operate/runbooks#back-up-every-week
name: Backup

on:
  schedule:
    - cron: '17 3 * * 1' # Mondays at 03:17 UTC
  workflow_dispatch:

permissions:
  contents: read

concurrency:
  group: backup

jobs:
  backup:
    runs-on: ubuntu-latest
    timeout-minutes: 150
${folder ? `    defaults:\n      run:\n        working-directory: ${JSON.stringify(folder)}\n` : ''}    steps:
      - uses: ${ACTIONS.checkout}
        with:
          persist-credentials: false
      - uses: ${ACTIONS.node}
        with:
          node-version: 24
          package-manager-cache: false
${managerStep(manager)}      - run: ${installCommand(options)}
      - name: Export and encrypt
        env:
${secretsOf(selfHosted).map(([name, secret]) => `          ${name}: \${{ secrets.${secret} }}`).join('\n')}
        run: ${execBinary(manager, 'nuxt-backend')} backup create --prod${files ? ' --files' : ''}
      - uses: ${ACTIONS.upload}
        with:
          path: ${JSON.stringify(`${folder ? `${folder}/` : ''}backup-*.zip.age`)}
          archive: false
          if-no-files-found: error
          retention-days: 35
`
}

/** The repository's root: the nearest folder with a \`.git\`, else the app's own. */
function repositoryOf(rootDir: string): string {
  for (let dir = rootDir; ; dir = dirname(dir)) {
    if (existsSync(join(dir, '.git'))) return dir
    if (dir === dirname(dir)) return rootDir
  }
}

/** The patterns of the .gitignore files that apply in the app's folder: its own and the repository's. */
function ignoredIn(dirs: readonly string[]): Set<string> {
  return new Set(dirs.flatMap(dir => (readTextIfPresent(join(dir, '.gitignore')) ?? '').split(/\r?\n/).map(line => line.trim().replace(/^\//, ''))))
}

/** What must stay out of git, each with the patterns that see to it. */
const KEPT_OUT = [
  { add: '.env.local', patterns: ['.env.local', '.env.*', '.env*', '*.local'] },
  { add: '*.zip.age', patterns: ['*.zip.age', '*.age'] },
] as const

/** The app's .gitignore with what it lacks. */
function withIgnored(text: string, ignored: ReadonlySet<string>): string {
  const missing = KEPT_OUT.filter(({ patterns }) => !patterns.some(pattern => ignored.has(pattern))).map(({ add }) => add)
  if (missing.length === 0) return text
  return `${text.trimEnd()}${text.trim() ? '\n\n' : ''}# Copies of the database, and the key that opens them (nuxt-backend backup)\n${missing.join('\n')}\n`
}

/** What stands above the private key in `.env.local`. */
const PRIVATE_KEY_COMMENT = '# Opens the copies `nuxt-backend backup` makes. Keep it in a password manager too: without it nobody can open one.'

/** What a public keys file says of itself. */
const PUBLIC_KEYS_COMMENT = `# Copies of the database are encrypted for each public key here: commit this file.
# The private key, ${PRIVATE_KEY_NAME}, opens them: never commit that one.
# To let someone else open them, add their public key on a line of its own.
`

/** What `backup init` did. */
export interface BackupInitReport {
  /** The files written, or under `--dry-run` to write, relative to the app's root: none on a second run. */
  files: string[]
  /** The private key: `created` in `.env.local`, `found` there, or `elsewhere` when only the public one is here. */
  key: 'created' | 'found' | 'elsewhere'
}

/** Notes a file as written and, but for a dry run, writes it: `text` is made only then. */
type Write = (file: string, text: () => string) => void

/** The key pair. The private key is kept first: no public key is ever left whose private one is nowhere. */
async function writeKeys(rootDir: string, write: Write, dryRun: boolean): Promise<BackupInitReport['key']> {
  const held = { ...readEnvFiles(rootDir), ...process.env }[PRIVATE_KEY_NAME]
  if (readPublicKeys(rootDir)?.length) return held ? 'found' : 'elsewhere'
  const key = held || (dryRun ? '' : await newPrivateKey())
  if (!held) write('.env.local', () => withLocalEnv(readTextIfPresent(join(rootDir, '.env.local')) ?? '', { [PRIVATE_KEY_NAME]: key }, PRIVATE_KEY_COMMENT))
  const publicKey = dryRun ? '' : await publicKeyOf(key)
  write(PUBLIC_KEYS_FILE, () => `${PUBLIC_KEYS_COMMENT}${publicKey}\n`)
  return held ? 'found' : 'created'
}

/** The workflow installs the app from its lockfile, so one that is not in git is a person's to commit. */
function lockfileFailure(rootDir: string, repository: string, ignored: ReadonlySet<string>): Failure[] {
  const lockfile = lockfileOf(rootDir)
  if (lockfile && !ignored.has(basename(lockfile))) return []
  const message = lockfile
    ? `the workflow installs the app from ${posix(relative(repository, lockfile))}, which .gitignore keeps out of git: take it out of .gitignore, and commit it.`
    : 'the workflow installs the app from its lockfile, and there is none: run your package manager\'s install, and commit the lockfile.'
  return [{ code: 'backup-lockfile', message, kind: 'person' }]
}

const posix = (path: string): string => path.replaceAll(sep, '/')

/** The commands left to run: give GitHub what production is read with, commit the files, and make the first copy. */
function nextSteps(files: readonly string[], selfHosted: boolean): string[] {
  const committed = files.filter(file => file !== '.env.local')
  return [
    ...selfHosted ? secretsOf(true).map(([, secret]) => `gh secret set ${secret}`) : ['npx convex deployment token create backup --prod | gh secret set BACKUP_DEPLOY_KEY'],
    ...committed.length > 0 ? [`git add ${committed.map(file => quoted(file)).join(' ')} && git commit -m "Back up the database every week" && git push`] : [],
    'gh workflow run backup.yml',
  ]
}

/** Write the workflow, the key pair and the .gitignore lines, each unless it is there: nothing that exists is changed but .gitignore and .env.local, which gain lines. */
export async function initBackups(rootDir: string, { files: withFiles, dryRun, print }: { files: boolean, dryRun: boolean, print: (line: string) => void }): Promise<{ report: BackupInitReport, errors: Failure[], next: string[] }> {
  const files: string[] = []
  const write: Write = (file, text) => {
    files.push(file)
    print(`[nuxt-backend] backup init: ${dryRun ? 'would write' : 'wrote'} ${file}`)
    if (dryRun) return
    mkdirSync(dirname(join(rootDir, file)), { recursive: true })
    writeFileSync(join(rootDir, file), text())
  }
  const repository = repositoryOf(rootDir)
  const ignored = ignoredIn([rootDir, repository])
  const gitignore = readTextIfPresent(join(rootDir, '.gitignore')) ?? ''
  // Before the key is written: it is out of git from its first moment.
  if (withIgnored(gitignore, ignored) !== gitignore) write('.gitignore', () => withIgnored(gitignore, ignored))
  const key = await writeKeys(rootDir, write, dryRun)

  const selfHosted = Boolean({ ...readEnvFiles(rootDir), ...process.env }.CONVEX_SELF_HOSTED_URL)
  const workflow = posix(relative(rootDir, join(repository, '.github/workflows/backup.yml')))
  if (!existsSync(join(rootDir, workflow))) {
    const manager = packageManagerOf(rootDir)
    write(workflow, () => renderWorkflow({ manager, berry: isBerry(rootDir, repository), folder: posix(relative(repository, rootDir)), files: withFiles, selfHosted }))
  }
  return { report: { files, key }, errors: lockfileFailure(rootDir, repository, ignored), next: nextSteps(files, selfHosted) }
}

/** Whether Yarn is version 2 or later: its settings file, which Yarn 1 has not, or the version `package.json` pins. */
function isBerry(rootDir: string, repository: string): boolean {
  return [rootDir, repository].some(dir => existsSync(join(dir, '.yarnrc.yml')) || /"packageManager"\s*:\s*"yarn@(?!1\.)/.test(readTextIfPresent(join(dir, 'package.json')) ?? ''))
}
