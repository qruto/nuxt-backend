import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { crc32 } from 'node:zlib'
import { runCommand } from 'citty'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { main } from '../../src/cli/main'
import { encryptFile, readPublicKeys } from '../../src/cli/backup/keys'
import type { Envelope } from '../../src/cli/contract'
import type { BackupCreateReport } from '../../src/cli/backup/command'
import { LOST_RUNS } from '../../src/cli/backup/resume'
import type { BackupRestoreReport } from '../../src/cli/backup/restore'
import type { BackupInitReport } from '../../src/cli/backup/workflow'
import { ConvexCliError, runConvex } from '#hub/convex-cli'

// `nuxt-backend backup`: the weekly copy's workflow and keys, a copy, and the
// way back. The encryption, the files and the ZIPs are real. The deployment
// is a stand-in that exports and imports as `convex export` and `convex
// import --replace-all` do, on made-up data; scripts/lib/backup-trip.mjs makes
// the same trip on a real Convex backend in CI.

vi.mock('#hub/convex-cli', async importOriginal => ({ ...await importOriginal<typeof import('#hub/convex-cli')>(), runConvex: vi.fn() }))

type Rows = Array<Record<string, unknown>>
/** What a deployment holds, by the path a snapshot gives each table. */
type Data = Record<string, Rows>

const USERS = '_components/backend/user'
const KEYS = '_components/backend/jwks'
const QUEUES = '_components/workflow/_components/workpool/_components/batchWorker/workers'
const olive = { _id: 'u1', email: 'olive@example.test' }
const piet = { _id: 'u2', email: 'piet@example.test' }

let rootDir: string
let temporary: string
/** Uploads by their path in a copy: the app's own, and those the package's component keeps. And the handle of each function it has, by name; none when the app was never deployed there. And what each pool waits for in vain. */
let deployment: { data: Data, uploads: Record<string, string>, functions?: Record<string, string>, lost?: Record<string, unknown[]> }
const UPLOADS = { '_storage/f1.txt': 'a drawing', '_components/backend/_storage/f2.txt': 'an avatar' }
/** Every ZIP the stand-in saw, to look for one left behind. */
let zips: string[]
let stdout: string[]
let stderr: string[]

/** The deployment's data as the ZIP Convex makes: a directory for each table, `_tables` beside them. */
function snapshot({ data, uploads }: typeof deployment, files: boolean): Uint8Array {
  const documents = (rows: Rows) => strToU8(rows.map(row => `${JSON.stringify(row)}\n`).join(''))
  return zipSync({
    '_tables/documents.jsonl': documents(Object.keys(data).map((name, id) => ({ name, id }))),
    ...Object.fromEntries(Object.entries(data).map(([path, rows]) => [`${path}/documents.jsonl`, documents(rows)])),
    ...(files ? { '_storage/documents.jsonl': documents([]), '_components/backend/_storage/documents.jsonl': documents([]), ...Object.fromEntries(Object.entries(uploads).map(([path, text]) => [path, strToU8(text)])) } : {}),
  })
}

/** Everything in the deployment gives way to what the ZIP holds; uploads only when it was made with them. */
function replaceAll(zip: Uint8Array): void {
  const entries = Object.entries(unzipSync(zip)).map(([name, bytes]) => [name, strFromU8(bytes)] as const)
  const tables = entries.filter(([name]) => name.endsWith('/documents.jsonl') && !/(?:^|\/)_(?:tables|storage)\//.test(name))
  deployment.data = Object.fromEntries(tables.map(([name, text]) => [name.replace('/documents.jsonl', ''), text.split('\n').filter(Boolean).map(line => JSON.parse(line) as Rows[number])]))
  if (entries.some(([name]) => name.startsWith('_storage/'))) deployment.uploads = Object.fromEntries(entries.filter(([name]) => name.endsWith('.txt')))
}

async function convex(_rootDir: string, args: string[]): Promise<{ stdout: string, stderr: string }> {
  if (args[0] === 'export') {
    const path = args[args.indexOf('--path') + 1]!
    zips.push(path)
    writeFileSync(path, snapshot(deployment, args.includes('--include-file-storage')))
  }
  else if (args[0] === 'import') {
    zips.push(args.at(-1)!)
    replaceAll(readFileSync(args.at(-1)!))
  }
  else if (args.includes('signingKeys:retire')) deployment.data[KEYS] = []
  else if (args.at(-1)!.includes('query(\'jwks\')')) return { stdout: JSON.stringify((deployment.data[KEYS] ?? []).map(key => key._id)), stderr: '' }
  else if (args.at(-1) === LOST_RUNS) {
    const lost = deployment.lost?.[args[args.indexOf('--component') + 1]!]
    if (!lost) throw new Error('convex run timed out after 30s')
    return { stdout: JSON.stringify(lost), stderr: '' }
  }
  else if (args.includes('complete:complete')) return { stdout: 'null', stderr: '' }
  else if (args.includes('lib:kick')) {
    if (args.at(-1)!.includes('gone')) throw new Error('convex run exited with code 1')
  }
  else if (args.includes('worker:pingWorker')) throw new Error('Could not find function for \'worker:pingWorker\'')
  else if (args.includes('loop:main')) return { stdout: 'null', stderr: '' }
  else if (args.includes('backend:resumeAfterRestore')) {
    if (!deployment.functions) throw new Error('Could not find function for \'backend:resumeAfterRestore\'')
    const { workflows } = JSON.parse(args.at(-1)!) as { workflows: string[] }
    return { stdout: JSON.stringify({ workflows: workflows.map(name => deployment.functions![name] ?? null) }), stderr: '' }
  }
  else throw new Error(`the stand-in has no answer for ${args.join(' ')}`)
  return { stdout: '', stderr: '' }
}

/** A ZIP as one past 4 GB is written: each size and place in a ZIP64 field, and a directory end of its own. */
function large(files: Record<string, string>): Buffer {
  const parts: Buffer[] = []
  const directory: Buffer[] = []
  let offset = 0
  for (const [name, text] of Object.entries(files)) {
    const [path, content] = [Buffer.from(name), Buffer.from(text)]
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034B50, 0)
    local.writeUInt16LE(path.length, 26)
    const entry = Buffer.alloc(46, 0)
    entry.writeUInt32LE(0x02014B50, 0)
    entry.writeUInt32LE(crc32(content), 16)
    for (const at of [20, 24, 42]) entry.writeUInt32LE(0xFFFFFFFF, at)
    entry.writeUInt16LE(path.length, 28)
    // A field of another kind first, such as a time, then the three numbers.
    const extra = Buffer.alloc(8 + 28)
    extra.writeUInt16LE(0x5455, 0)
    extra.writeUInt16LE(4, 2)
    extra.writeUInt16LE(1, 8)
    extra.writeUInt16LE(24, 10)
    ;[content.length, content.length, offset].forEach((number, index) => extra.writeBigUInt64LE(BigInt(number), 12 + index * 8))
    entry.writeUInt16LE(extra.length, 30)
    parts.push(local, path, content)
    directory.push(entry, path, extra)
    offset += 30 + path.length + content.length
  }
  const end = Buffer.alloc(56 + 20 + 22)
  end.writeUInt32LE(0x06064B50, 0)
  end.writeBigUInt64LE(BigInt(Buffer.concat(directory).length), 40)
  end.writeBigUInt64LE(BigInt(offset), 48)
  end.writeUInt32LE(0x07064B50, 56)
  end.writeBigUInt64LE(BigInt(offset + Buffer.concat(directory).length), 64)
  end.writeUInt32LE(0x06054B50, 76)
  end.fill(0xFF, 88, 96)
  return Buffer.concat([...parts, ...directory, end])
}

/** `plain`, encrypted for the app's keys as `file`. */
async function encryptedAs(file: string, plain: Buffer): Promise<void> {
  write('plain.zip', '')
  writeFileSync(join(rootDir, 'plain.zip'), plain)
  await encryptFile(join(rootDir, 'plain.zip'), join(rootDir, file), readPublicKeys(rootDir)!)
}

/** What the Convex CLI was run with, a ZIP's path left out. */
const ran = () => vi.mocked(runConvex).mock.calls.map(([, args]) => args.filter(arg => !arg.endsWith('.zip')).join(' ').replace(/(--inline-query) [\s\S]+/, '$1'))

async function backup<Data>(...args: string[]): Promise<Envelope<Data>> {
  stdout = []
  await runCommand(main, { rawArgs: ['backup', ...args, '--cwd', rootDir, '--json'] })
  return JSON.parse(stdout.join('\n')) as Envelope<Data>
}

const read = (file: string) => readFileSync(join(rootDir, file), 'utf8')
const write = (file: string, text: string) => {
  mkdirSync(join(rootDir, file, '..'), { recursive: true })
  writeFileSync(join(rootDir, file), text)
}

beforeEach(() => {
  for (const name of ['CONVEX_DEPLOY_KEY', 'CONVEX_DEPLOYMENT', 'CONVEX_SELF_HOSTED_URL', 'BACKUP_PRIVATE_KEY', 'GITHUB_ACTIONS']) vi.stubEnv(name, undefined)
  rootDir = mkdtempSync(join(tmpdir(), 'nuxt-backend-backup-app-'))
  temporary = mkdtempSync(join(tmpdir(), 'nuxt-backend-backup-tmp-'))
  vi.stubEnv('TMPDIR', temporary)
  vi.stubEnv('TEMP', temporary)
  mkdirSync(join(rootDir, '.git'))
  write('package.json', '{ "name": "app" }\n')
  write('package-lock.json', '{}\n')
  write('.gitignore', 'node_modules\n.env.*\n')
  write('.env.local', 'CONVEX_DEPLOYMENT=dev:made-up-1\n')
  deployment = { data: { strips: [{ _id: 's1', idea: 'Two pigeons open a café' }, { _id: 's2', idea: 'A cat runs for mayor' }], [USERS]: [olive, piet], [KEYS]: [{ _id: 'k1' }], empty: [] }, uploads: { ...UPLOADS }, functions: { 'exports:ready': 'function://exports:ready', 'mails:drip': 'function://mails:drip' } }
  zips = []
  stderr = []
  vi.mocked(runConvex).mockReset().mockImplementation(convex)
  vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => void stdout.push(args.map(String).join(' ')))
  vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => void stderr.push(args.map(String).join(' ')))
})

afterEach(() => {
  // Whatever a command did, it left nothing unencrypted behind.
  expect(readdirSync(temporary)).toEqual([])
  expect(zips.filter(zip => existsSync(zip))).toEqual([])
  rmSync(rootDir, { recursive: true, force: true })
  rmSync(temporary, { recursive: true, force: true })
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  process.exitCode = undefined
})

describe('backup init', () => {
  it('writes the workflow, the key pair and the .gitignore line, and nothing on a second run', async () => {
    const { data, next, ok } = await backup<BackupInitReport>('init')
    expect(ok).toBe(true)
    expect(data).toEqual({ files: ['.gitignore', '.env.local', 'backup.pub', '.github/workflows/backup.yml'], key: 'created' })
    expect(read('.gitignore')).toBe('node_modules\n.env.*\n\n# Copies of the database, and the key that opens them (nuxt-backend backup)\n*.zip.age\n')
    expect(next).toEqual([
      'npx convex deployment token create backup --prod | gh secret set BACKUP_DEPLOY_KEY',
      'git add .gitignore backup.pub .github/workflows/backup.yml && git commit -m "Back up the database every week" && git push',
      'gh workflow run backup.yml',
    ])
    const held = [read('.env.local'), read('backup.pub')]
    expect((await backup<BackupInitReport>('init')).data).toEqual({ files: [], key: 'found' })
    expect([read('.env.local'), read('backup.pub')]).toEqual(held)
  })

  it('keeps the private key in .env.local alone, and never says it', async () => {
    const envelope = await backup('init')
    const [, key] = /^BACKUP_PRIVATE_KEY="?(AGE-SECRET-KEY-PQ-1\w+)/m.exec(read('.env.local'))!
    expect(read('.env.local')).toContain('CONVEX_DEPLOYMENT=dev:made-up-1')
    for (const text of [JSON.stringify(envelope), stderr.join('\n'), read('backup.pub'), read('.github/workflows/backup.yml')]) expect(text).not.toContain(key)
    expect(stderr.join('\n')).toContain('Without it nobody can open a copy')
  })

  it('writes nothing under --dry-run, and names what it would', async () => {
    const { data } = await backup<BackupInitReport>('init', '--dry-run')
    expect(data).toEqual({ files: ['.gitignore', '.env.local', 'backup.pub', '.github/workflows/backup.yml'], key: 'created' })
    expect(existsSync(join(rootDir, 'backup.pub'))).toBe(false)
    expect(existsSync(join(rootDir, '.github'))).toBe(false)
    expect(read('.env.local')).toBe('CONVEX_DEPLOYMENT=dev:made-up-1\n')
  })

  it('makes no second key pair where a colleague has the private one, nor where only the public one was lost', async () => {
    await backup('init')
    const [env, publicKeys] = [read('.env.local'), read('backup.pub')]
    write('.env.local', '')
    expect((await backup<BackupInitReport>('init')).data).toEqual({ files: [], key: 'elsewhere' })
    write('.env.local', env)
    rmSync(join(rootDir, 'backup.pub'))
    expect((await backup<BackupInitReport>('init')).data).toEqual({ files: ['backup.pub'], key: 'found' })
    expect(read('backup.pub')).toBe(publicKeys)
  })

  it('keeps .env.local out of git where nothing does yet', async () => {
    rmSync(join(rootDir, '.gitignore'))
    await backup('init')
    expect(read('.gitignore')).toMatch(/^\.env\.local$/m)
  })

  it('gives the deploy key to the one step that exports, and pins every action to a commit', async () => {
    await backup('init')
    const workflow = read('.github/workflows/backup.yml')
    expect(workflow.match(/secrets\./g)).toHaveLength(1)
    expect(workflow).toContain('          CONVEX_DEPLOY_KEY: ${{ secrets.BACKUP_DEPLOY_KEY }}\n        run: npx nuxt-backend backup create --prod\n')
    expect(workflow).toContain('permissions:\n  contents: read\n')
    const actions = [...workflow.matchAll(/uses: (.+)/g)].map(match => match[1])
    expect(actions).toHaveLength(3)
    for (const action of actions) expect(action).toMatch(/^[\w-]+\/[\w-]+@[0-9a-f]{40} # v\d+\.\d+\.\d+$/)
    // Only what is encrypted may be uploaded.
    expect(workflow).toContain('path: "backup-*.zip.age"\n')
    expect(workflow.match(/run: .+/g)).toEqual(['run: npm ci --ignore-scripts', 'run: npx nuxt-backend backup create --prod'])
  })

  it.each([
    ['pnpm-lock.yaml', '{}', ['run: corepack enable', 'run: pnpm install --frozen-lockfile --ignore-scripts', 'run: pnpm exec nuxt-backend backup create --prod --files']],
    ['yarn.lock', '{}', ['run: corepack enable', 'run: yarn install --frozen-lockfile --ignore-scripts', 'run: yarn nuxt-backend backup create --prod --files']],
    ['yarn.lock', '{ "packageManager": "yarn@4.12.0" }', ['run: corepack enable', 'run: yarn install --immutable --mode=skip-build', 'run: yarn nuxt-backend backup create --prod --files']],
    ['bun.lock', '{}', ['run: bun install --frozen-lockfile --ignore-scripts', 'run: bunx nuxt-backend backup create --prod --files']],
  ])('installs from %s with the package manager that wrote it (%s)', async (lockfile, manifest, commands) => {
    rmSync(join(rootDir, 'package-lock.json'))
    write(lockfile, '')
    write('package.json', manifest)
    await backup('init', '--files')
    expect(read('.github/workflows/backup.yml').match(/run: .+/g)).toEqual(commands)
  })

  it('puts the workflow at the root of the repository, and works in the app\'s folder', async () => {
    rmSync(join(rootDir, '.git'), { recursive: true })
    const repository = rootDir
    mkdirSync(join(repository, '.git'))
    rootDir = join(repository, 'apps/web')
    try {
      write('package.json', '{}')
      write('.gitignore', '.env.local\n')
      const { data, next } = await backup<BackupInitReport>('init')
      expect(data.files).toEqual(['.gitignore', '.env.local', 'backup.pub', '../../.github/workflows/backup.yml'])
      expect(next[1]).toContain('git add .gitignore backup.pub ../../.github/workflows/backup.yml ')
      const workflow = read('../../.github/workflows/backup.yml')
      expect(workflow).toContain('working-directory: "apps/web"')
      expect(workflow).toContain('path: "apps/web/backup-*.zip.age"')
    }
    finally {
      rootDir = repository
    }
  })

  it('reads a self-hosted production with its admin key', async () => {
    write('.env.local', 'CONVEX_SELF_HOSTED_URL=https://backend.example.test\n')
    const { next } = await backup('init')
    expect(read('.github/workflows/backup.yml')).toContain('          CONVEX_SELF_HOSTED_URL: ${{ secrets.BACKUP_BACKEND_URL }}\n          CONVEX_SELF_HOSTED_ADMIN_KEY: ${{ secrets.BACKUP_ADMIN_KEY }}\n')
    expect(next.slice(0, 2)).toEqual(['gh secret set BACKUP_BACKEND_URL', 'gh secret set BACKUP_ADMIN_KEY'])
  })

  it.each([
    ['is ignored', () => write('.gitignore', '.env.*\npackage-lock.json\n'), 'package-lock.json, which .gitignore keeps out of git'],
    ['is missing', () => rmSync(join(rootDir, 'package-lock.json')), 'there is none'],
  ])('asks a person for the lockfile when it %s: the workflow installs from it', async (_, arrange, message) => {
    arrange()
    const { errors } = await backup('init')
    expect(errors).toEqual([expect.objectContaining({ code: 'backup-lockfile', message: expect.stringContaining(message) })])
    expect(process.exitCode).toBe(3)
  })
})

describe('backup create', () => {
  beforeEach(async () => {
    await backup('init')
  })

  it('writes one encrypted copy, with nothing in it to read', async () => {
    const { data, deployment: target } = await backup<BackupCreateReport>('create')
    expect(data).toEqual({ file: expect.stringMatching(/^backup-dev-\d{4}-\d\d-\d\d-\d{4}\.zip\.age$/), bytes: statSync(join(rootDir, data.file)).size, files: false, keys: 1 })
    expect(target).toEqual({ kind: 'cloud-dev', id: 'dev:made-up-1' })
    const copy = readFileSync(join(rootDir, data.file), 'latin1')
    expect(copy.startsWith('age-encryption.org/v1\n')).toBe(true)
    for (const word of ['olive', 'pigeons', 'documents.jsonl', 'PK\u0003\u0004']) expect(copy).not.toContain(word)
    expect(ran()).toEqual(['export --path'])
  })

  it('copies production with --prod, uploads with --files, to the file --out names', async () => {
    expect((await backup<BackupCreateReport>('create', '--prod', '--files', '--out', 'mine.zip.age')).data).toMatchObject({ file: 'mine.zip.age', files: true })
    expect(ran()).toEqual(['export --prod --path --include-file-storage'])
    // A copy is never written over another.
    const { errors } = await backup('create', '--out', 'mine.zip.age')
    expect(errors[0]).toMatchObject({ code: 'backup-exists' })
    expect(ran()).toHaveLength(1)
  })

  it('exports nothing without a public key to encrypt it for', async () => {
    write('backup.pub', '# none yet\n')
    const { errors } = await backup('create')
    expect(errors[0]).toMatchObject({ code: 'backup-key', fix: 'npx nuxt-backend backup init' })
    expect(process.exitCode).toBe(2)
    expect(ran()).toEqual([])
  })

  it('leaves no file behind for a key that is none', async () => {
    write('backup.pub', 'ssh-ed25519 AAAA someone@example.test\n')
    const { errors } = await backup('create', '--out', 'mine.zip.age')
    expect(errors[0]).toMatchObject({ code: 'backup-key', message: expect.stringContaining('a key in backup.pub can\'t be used') })
    expect(readdirSync(rootDir).filter(file => file.startsWith('mine'))).toEqual([])
  })

  it('leaves no file behind when the export fails, is still under way or cannot be read', async () => {
    for (const [answer, code] of [
      [() => Promise.reject(new ConvexCliError('convex export exited with code 1: Export failed.', { code: 1, signal: null, timedOut: false, stderrTail: 'Export failed.' })), 'deployment-refused'],
      [() => Promise.resolve({ stdout: '', stderr: '' }), 'deployment-unanswered'],
      [async (_: string, args: string[]) => {
        writeFileSync(args[args.indexOf('--path') + 1]!, snapshot(deployment, false).slice(0, -30))
        return { stdout: '', stderr: '' }
      }, 'backup-unreadable'],
    ] as const) {
      vi.mocked(runConvex).mockImplementationOnce(answer)
      expect((await backup('create', '--out', 'mine.zip.age')).errors[0]).toMatchObject({ code })
      expect(readdirSync(rootDir).filter(file => file.startsWith('mine'))).toEqual([])
    }
  })

  it('names the missing secret on GitHub\'s machine', async () => {
    vi.stubEnv('GITHUB_ACTIONS', 'true')
    vi.stubEnv('CONVEX_DEPLOY_KEY', '')
    const { errors } = await backup('create', '--prod')
    expect(errors[0]).toMatchObject({ code: 'backup-deploy-key', message: expect.stringContaining('BACKUP_DEPLOY_KEY') })
    expect(process.exitCode).toBe(3)
    vi.stubEnv('CONVEX_DEPLOY_KEY', 'prod:made-up-2|not-a-key')
    expect((await backup('create', '--prod')).ok).toBe(true)
  })

  it('refuses a deploy key that is not the deployment\'s it was told to copy', async () => {
    vi.stubEnv('CONVEX_DEPLOY_KEY', 'preview:team:app|not-a-key')
    expect((await backup('create', '--prod')).errors[0]).toMatchObject({ code: 'refused', message: expect.stringContaining('preview deploy key') })
    expect(ran()).toEqual([])
  })
})

describe('backup restore', () => {
  let copy: string

  beforeEach(async () => {
    await backup('init')
    copy = (await backup<BackupCreateReport>('create', '--out', 'week.zip.age')).data.file
    vi.mocked(runConvex).mockClear()
  })

  it('opens and checks a copy under --dry-run, and changes nothing', async () => {
    const { data } = await backup<BackupRestoreReport>('restore', copy, '--dry-run')
    expect(data).toEqual({ tables: [{ name: 'backend/jwks', rows: 1 }, { name: 'backend/user', rows: 2 }, { name: 'strips', rows: 2 }], files: null, safetyCopy: null, returned: null, stoppedWorkflows: null })
    expect(ran()).toEqual([])
  })

  it('brings back what was deleted, and the copy it made first undoes the restore', async () => {
    const before = structuredClone(deployment.data)
    deployment.data = { ...before, strips: [{ _id: 's3', idea: 'made since' }], [USERS]: [olive] }
    const since = structuredClone(deployment.data)

    const { data, next } = await backup<BackupRestoreReport>('restore', copy)
    expect(ran()).toEqual(['export --path', 'import --replace-all -y', 'run backend:resumeAfterRestore {"workflows":[]}'])
    expect(deployment.data).toEqual(before)
    // Piet had deleted their account since the copy was made.
    expect(data.returned).toEqual(['u2'])
    expect(stderr.join('\n')).toContain('1 account is back that had been deleted since the copy was made: u2')
    expect(next).toEqual(['npx nuxt-backend doctor --fix'])

    expect(data.safetyCopy).toMatch(/^before-restore-dev-.+\.zip\.age$/)
    await backup('restore', data.safetyCopy!, '--no-safety-copy')
    expect(deployment.data).toEqual(since)
  })

  // The names say the minute, and a restore of a small app takes seconds.
  it('can be undone within the minute, and keeps a copy of what was there each time', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-31T15:57:00Z') })
    try {
      const before = structuredClone(deployment.data)
      deployment.data = { ...before, strips: [{ _id: 's3', idea: 'made since' }] }
      const since = structuredClone(deployment.data)

      const first = await backup<BackupRestoreReport>('restore', copy)
      const undone = await backup<BackupRestoreReport>('restore', first.data.safetyCopy!)
      expect(undone.errors).toEqual([])
      expect(deployment.data).toEqual(since)
      expect([first, undone].map(({ data }) => data.safetyCopy)).toEqual(['before-restore-dev-2026-12-31-1557.zip.age', 'before-restore-dev-2026-12-31-1557-2.zip.age'])
      await backup('restore', undone.data.safetyCopy!, '--no-safety-copy')
      expect(deployment.data).toEqual(before)
    }
    finally {
      vi.useRealTimers()
    }
  })

  it('leaves the uploads alone for a copy without them, and puts back those of a copy with them', async () => {
    await backup('create', '--files', '--out', 'files.zip.age')
    deployment.uploads = { '_storage/f3.txt': 'drawn since' }
    await backup('restore', copy, '--no-safety-copy')
    expect(deployment.uploads).toEqual({ '_storage/f3.txt': 'drawn since' })
    vi.mocked(runConvex).mockClear()
    const { data } = await backup<BackupRestoreReport>('restore', 'files.zip.age')
    expect(data.files).toBe(2)
    // The uploads it replaces are in the safety copy.
    expect(ran()[0]).toBe('export --path --include-file-storage')
    expect(deployment.uploads).toEqual(UPLOADS)
  })

  it('starts the job queues again, which would wait for a run that did not come with the copy', async () => {
    const queue = (name: string, kind: string) => ({ _id: name, name, status: { kind } })
    deployment.data[QUEUES] = [queue('main', 'running'), queue('gone', 'running'), queue('mail', 'idle'), queue('paused', 'stopped')]
    deployment.data['_components/counts/_components/batchWorker/workers'] = [queue('ops', 'running')]
    await backup('create', '--out', 'queues.zip.age')
    vi.mocked(runConvex).mockClear()
    const { ok, next } = await backup<BackupRestoreReport>('restore', 'queues.zip.age', '--no-safety-copy')
    const kick = (name: string, component = 'workflow/workpool') => `run --component ${component}/batchWorker lib:kick {"name":"${name}"}`
    // The app had stopped one itself. The workpool first puts its own functions in its queue's row again.
    expect(ran()).toEqual(['run --component backend --inline-query', 'import --replace-all -y', 'run --component counts worker:pingWorker {}', kick('ops', 'counts'), 'run --component workflow/workpool loop:main {}', kick('main'), kick('gone'), kick('mail'), 'run backend:resumeAfterRestore {"workflows":[]}'])
    // One that does not start fails nothing: the data is back.
    expect(ok).toBe(true)
    expect(stderr.join('\n')).toContain('started 3 job queues again. In another deployment than the copy\'s, 2 of them run only once the next job is added')
    expect(next).toEqual(['npx convex run --component workflow/workpool/batchWorker lib:kick \'{"name":"gone"}\'', 'npx nuxt-backend doctor --fix'])
  })

  it('names the workflows that were under way and can\'t go on here, but for the ones a job runs on', async () => {
    const flow = (id: string, name: string, more: Record<string, unknown> = {}) => ({ _id: id, name, workflowHandle: `function://${name}`, ...more })
    deployment.data['_components/backend/jobQueue'] = [{ _id: 'q', wake: 'function://jobs:runQueue' }]
    deployment.data['_components/backend/_components/workflow/workflows'] = [
      flow('w1', 'exports:ready'),
      flow('w2', 'exports:ready'),
      flow('w3', 'mails:drip', { onComplete: { fnHandle: 'function://mails:done' } }),
      flow('w4', 'exports:ready', { runResult: { kind: 'success' } }),
      flow('w5', 'strips:draw', { onComplete: { fnHandle: 'function://jobs:runQueue' } }),
    ]
    // The app's own table, which only shares the name.
    deployment.data.workflows = [{ _id: 'a1', name: 'Onboarding' }]
    await backup('create', '--out', 'flows.zip.age')
    const here = await backup<BackupRestoreReport>('restore', 'flows.zip.age', '--no-safety-copy')
    expect(here.data.stoppedWorkflows).toEqual([])
    expect(stderr.join('\n')).not.toContain('Start again the ones')

    // Another deployment: the same functions, each by a handle of its own, and one that no deploy brought.
    deployment.functions = { 'exports:ready': 'function://elsewhere' }
    const elsewhere = await backup<BackupRestoreReport>('restore', 'flows.zip.age', '--no-safety-copy')
    expect(elsewhere.data.stoppedWorkflows).toEqual([{ name: 'exports:ready', runs: 2 }, { name: 'mails:drip', runs: 1 }])
    expect(stderr.join('\n')).toContain('can\'t go on in another deployment than the copy\'s: exports:ready (2). Start again the ones you still need.')
    expect(stderr.join('\n')).toContain('can\'t go on, because this deployment has no such functions: mails:drip (1).')
  })

  it('ends what was running when the copy was made, which would keep its place in its pool for a week', async () => {
    const pool = (running: string[]) => [{ _id: 'state', running: running.map(workId => ({ workId })) }]
    Object.assign(deployment.data, {
      '_components/backend/_components/workflow/_components/workpool/internalState': pool(['a', 'b']),
      '_components/backend/_components/outgoingPool/internalState': pool(['c']),
      '_components/backend/_components/planStarts/internalState': pool([]),
      '_components/resend/_components/emailWorkpool/internalState': pool(['d']),
    })
    await backup('create', '--out', 'running.zip.age')
    vi.mocked(runConvex).mockClear()
    // Of the workflows' two, one still runs. The third pool does not answer.
    const ended = { workId: 'a', attempt: 0, runResult: { kind: 'failed', error: 'over' } }
    deployment.lost = { 'backend/workflow/workpool': [ended], 'backend/outgoingPool': [] }
    const { ok } = await backup<BackupRestoreReport>('restore', 'running.zip.age')
    const [complete, ...others] = ran().filter(line => line.includes('complete:complete'))
    expect(complete).toBe(`run --component backend/workflow/workpool complete:complete ${JSON.stringify({ jobs: [ended] })}`)
    expect(others).toEqual([])
    expect(ran().filter(line => line.endsWith('--inline-query'))).toHaveLength(3)
    expect(ok).toBe(true)
    expect(stderr.join('\n')).toContain('1 background call was running when the copy was made')
    expect(stderr.join('\n')).toContain('what resend/emailWorkpool was running when the copy was made may keep its place there for a week')
  })

  it('leaves the command to run when the app does not answer after the import', async () => {
    delete deployment.functions
    const { ok, data, next } = await backup<BackupRestoreReport>('restore', copy, '--no-safety-copy')
    expect(ok).toBe(true)
    expect(data.stoppedWorkflows).toBeNull()
    expect(next).toEqual(['npx convex run backend:resumeAfterRestore', 'npx nuxt-backend doctor --fix'])
  })

  it('reads a copy with many tables without a warning', async () => {
    for (let n = 0; n < 20; n++) deployment.data[`table${n}`] = [{ _id: `${n}` }]
    const warnings: string[] = []
    const heard = (warning: Error) => void warnings.push(warning.message)
    process.on('warning', heard)
    await backup('create', '--out', 'many.zip.age')
    expect((await backup<BackupRestoreReport>('restore', 'many.zip.age', '--dry-run')).data.tables).toHaveLength(23)
    await new Promise(resolve => setImmediate(resolve))
    process.off('warning', heard)
    expect(warnings).toEqual([])
  })

  it('reads the ZIP a large export is, whose sizes and places are 64 bits long', async () => {
    const plain = large({ 'strips/documents.jsonl': '{"_id":"s1"}\n{"_id":"s2"}\n', '_storage/documents.jsonl': '', '_storage/f1.txt': 'a drawing' })
    await encryptedAs('large.zip.age', plain)
    expect((await backup<BackupRestoreReport>('restore', 'large.zip.age', '--dry-run')).data).toMatchObject({ tables: [{ name: 'strips', rows: 2 }], files: 1 })

    // One damaged where the encryption can't tell: Convex's own ZIP was, or the disk under it.
    for (const [at, what] of [[0, 'strips/documents.jsonl is damaged'], [60, 'strips/documents.jsonl is damaged'], [plain.length - 98, 'its directory is damaged']] as const) {
      const damaged = Buffer.from(plain)
      damaged[at]! ^= 1
      await encryptedAs(`damaged-${at}.zip.age`, damaged)
      const { errors } = await backup('restore', `damaged-${at}.zip.age`)
      expect(errors[0]).toMatchObject({ code: 'backup-unreadable', message: expect.stringContaining(what) })
    }
    expect(ran()).toEqual([])
  })

  it.each([
    ['with the copy it makes first', [], []],
    ['without one', ['--no-safety-copy'], null],
  ])('drops the signing keys of another deployment, which this one cannot read, %s', async (_how, flags, returned) => {
    deployment.data = { [USERS]: [{ _id: 'other' }], [KEYS]: [{ _id: 'k9' }] }
    const { data } = await backup<BackupRestoreReport>('restore', copy, ...flags)
    expect(ran().at(-1)).toBe(`run --component backend signingKeys:retire {"keyVersion":${Number.MAX_SAFE_INTEGER}}`)
    expect(deployment.data[KEYS]).toEqual([])
    // No account in common: these are not accounts someone deleted.
    expect(data.returned).toEqual(returned)
  })

  it('writes production with --prod --yes alone, and sends the seller to the provider', async () => {
    const { errors } = await backup('restore', copy, '--prod')
    expect(errors[0]).toMatchObject({ code: 'unconfirmed', message: expect.stringContaining('Everything it holds is replaced with what the copy holds.') })
    expect(ran()).toEqual([])

    write('convex.json', '{ "functions": "backend/" }')
    write('backend/backend.ts', 'import { defineBackend } from \'nuxt-backend\'\nexport const backend = defineBackend({ billing: { catalog, products } })\n')
    const { next } = await backup('restore', copy, '--prod', '--yes')
    expect(ran()).toEqual(['export --prod --path', 'import --prod --replace-all -y', 'run --prod backend:resumeAfterRestore {"workflows":[]}'])
    expect(next).toEqual(['npx nuxt-backend billing resync --prod --yes', 'npx nuxt-backend doctor --fix --prod'])
  })

  it('changes nothing for a copy that was cut off, changed, or is none', async () => {
    const path = join(rootDir, copy)
    const whole = readFileSync(path)
    const damaged = Buffer.from(whole)
    damaged[whole.length - 40]! ^= 1
    for (const bytes of [whole.subarray(0, -20), damaged, Buffer.from('PK, and no copy'), Buffer.alloc(0)]) {
      writeFileSync(path, bytes)
      const { errors } = await backup('restore', copy)
      expect(errors[0]).toMatchObject({ code: 'backup-unreadable', message: expect.stringContaining('Nothing was changed') })
      expect(process.exitCode).toBe(1)
    }
    expect(ran()).toEqual([])
    expect((await backup('restore', 'nowhere.zip.age')).errors[0]).toMatchObject({ code: 'backup-missing' })
  })

  it('changes nothing for a large copy cut off where one of its parts ends', async () => {
    deployment.data.noise = Array.from({ length: 4000 }, (_, index) => ({ _id: `n${index}`, text: crypto.randomUUID() }))
    const { data } = await backup<BackupCreateReport>('create', '--out', 'large.zip.age')
    const path = join(rootDir, 'large.zip.age')
    const header = readFileSync(path).indexOf('\n', readFileSync(path).indexOf('\n--- ') + 1) + 1
    const part = 64 * 1024 + 16
    expect(data.bytes!).toBeGreaterThan(header + 16 + part)
    truncateSync(path, header + 16 + part)
    expect((await backup('restore', 'large.zip.age', '--dry-run')).errors[0]).toMatchObject({ code: 'backup-unreadable' })
  })

  it('needs the private key, and says so when it is another one', async () => {
    const env = read('.env.local')
    write('.env.local', 'CONVEX_DEPLOYMENT=dev:made-up-1\n')
    expect((await backup('restore', copy)).errors[0]).toMatchObject({ code: 'backup-key', message: expect.stringContaining('BACKUP_PRIVATE_KEY is not set') })
    expect(process.exitCode).toBe(3)

    rmSync(join(rootDir, 'backup.pub'))
    await backup('init')
    expect((await backup('restore', copy)).errors[0]).toMatchObject({ code: 'backup-key', message: expect.stringContaining('encrypted for other keys') })
    vi.stubEnv('BACKUP_PRIVATE_KEY', 'not-a-key')
    expect((await backup('restore', copy)).errors[0]).toMatchObject({ code: 'backup-key', message: expect.stringContaining('is not a private key') })
    expect(ran()).toEqual([])

    vi.stubEnv('BACKUP_PRIVATE_KEY', /^BACKUP_PRIVATE_KEY="?([\w-]+)/m.exec(env)![1])
    expect((await backup('restore', copy, '--dry-run')).ok).toBe(true)
  })

  it('opens for each key in backup.pub: a colleague\'s too', async () => {
    const [mine, publicKeys] = [read('.env.local'), read('backup.pub')]
    rmSync(join(rootDir, 'backup.pub'))
    write('.env.local', '')
    await backup('init')
    const colleague = read('.env.local')
    write('backup.pub', `${publicKeys}${read('backup.pub')}`)
    expect((await backup<BackupCreateReport>('create', '--out', 'both.zip.age')).data.keys).toBe(2)
    for (const env of [mine, colleague]) {
      write('.env.local', env)
      expect((await backup('restore', 'both.zip.age', '--dry-run')).ok).toBe(true)
    }
  })

  it('leaves the deployment as Convex left it when the import is refused, with the safety copy in place', async () => {
    const held = structuredClone(deployment.data)
    vi.mocked(runConvex).mockImplementationOnce(convex).mockRejectedValueOnce(new ConvexCliError('convex import exited with code 1: Hit an error while importing: strips does not match the schema', { code: 1, signal: null, timedOut: false, stderrTail: 'strips does not match the schema' }))
    const { errors } = await backup('restore', copy)
    expect(errors[0]).toMatchObject({ code: 'deployment-refused', message: expect.stringContaining('does not match the schema') })
    expect(deployment.data).toEqual(held)
    expect(readdirSync(rootDir).filter(file => file.startsWith('before-restore-dev-'))).toHaveLength(1)
  })
})
