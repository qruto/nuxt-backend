import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { backendFileOf, setsOption } from '../../backend-file'
import { runConvex } from '../../convex-cli'
import { readEnvFiles } from '../../deployment'
import { deploymentFlags } from '../../env-push'
import { askOnTerminal } from '../ask'
import { canPrompt } from '../contract'
import { CommandFailure, refusal } from '../failure'
import { copyName, inPrivateFolder, makeCopy, readSnapshot, SNAPSHOT_TIMEOUT_MS } from './copy'
import { decryptFile, PRIVATE_KEY_NAME, publicKeyOf, readPublicKeys, SealedCopy } from './keys'
import type { Snapshot, SnapshotTable } from './snapshot'

// Putting a copy back. The copy is opened and read whole before anything on
// the deployment changes, and what the deployment holds is copied first, so a
// restore of the wrong file can itself be undone.

/** The tables the comparison below reads, in the package's own component. */
const ACCOUNTS = 'backend/user'
const SIGNING_KEYS = 'backend/jwks'
/** Where `@convex-dev/batch-worker` keeps its queues: the workpool, the workflows, the emails and the rate limiter each nest one. */
const QUEUES = /(?:^|\/)batchWorker\/workers$/

/** What `backup restore` did, or under `--dry-run` would do. */
export interface BackupRestoreReport {
  /** The tables in the copy that hold something, and how many documents each does. */
  tables: SnapshotTable[]
  /** The uploaded files in the copy; `null` when it was made without them, which leaves the deployment's files alone. */
  files: number | null
  /** The encrypted copy of what the deployment held before, relative to the app's root; `null` when none was made. */
  safetyCopy: string | null
  /** The ids of the accounts the copy brought back: the deployment had deleted them since. `null` when the two were not compared. */
  returned: string[] | null
}

/** The private key: from the env, else `.env.local`, else asked for at the terminal, where it is not echoed. */
async function privateKeyOf(rootDir: string, json: boolean): Promise<string> {
  const held = process.env[PRIVATE_KEY_NAME] || readEnvFiles(rootDir)[PRIVATE_KEY_NAME]
  if (held) return held
  const typed = !json && canPrompt() ? await askOnTerminal(`[nuxt-backend] ${PRIVATE_KEY_NAME}, the private key that opens the copy: `, { secret: true }) : ''
  if (typed) return typed
  throw new CommandFailure({ code: 'backup-key', message: `a copy opens with the private key, and ${PRIVATE_KEY_NAME} is not set: put it in .env.local for this run.`, kind: 'person' })
}

/** Decrypt the copy, and say what is wrong with one that does not open. */
async function open(file: string, to: string, privateKey: string): Promise<void> {
  try {
    await decryptFile(file, to, privateKey)
  }
  catch (error) {
    if (!(error instanceof SealedCopy)) throw error
    throw error.reason === 'other-key'
      ? refusal(`this copy was encrypted for other keys than ${PRIVATE_KEY_NAME}: use the private key whose public one was in backup.pub when the copy was made.`, { code: 'backup-key' })
      : new CommandFailure({ code: 'backup-unreadable', message: 'the copy is damaged, was cut off, or is no encrypted copy. Download it again, or take another one. Nothing was changed.' })
  }
}

/** What a restore compares: the accounts and the signing keys, by id. */
interface Known {
  accounts: Set<string>
  signingKeys: Set<string>
}

async function known(snapshot: Snapshot): Promise<Known> {
  const ids = async (table: string) => {
    const found = new Set<string>()
    for await (const { _id } of snapshot.documents(table)) found.add(String(_id))
    return found
  }
  return { accounts: await ids(ACCOUNTS), signingKeys: await ids(SIGNING_KEYS) }
}

/** A queue that runs jobs: the component that keeps it, such as `workflow/workpool/batchWorker`, and its name there. */
interface Queue {
  component: string
  name: string
}

/** The queues of a copy, but for one the app had stopped itself. */
async function queuesOf(snapshot: Snapshot, tables: readonly SnapshotTable[]): Promise<Queue[]> {
  const queues: Queue[] = []
  for (const { name: table } of tables) {
    if (!QUEUES.test(table)) continue
    for await (const { name, status } of snapshot.documents(table)) {
      if ((status as { kind?: string } | undefined)?.kind !== 'stopped') queues.push({ component: table.replace(/\/workers$/, ''), name: String(name) })
    }
  }
  return queues
}

/** The accounts of the copy the deployment had no more. None when they have no account in common: the copy is another deployment's. */
function returnedAccounts(copy: Known, before: Known): string[] {
  const gone = [...copy.accounts].filter(id => !before.accounts.has(id))
  return gone.length < copy.accounts.size ? gone : []
}

export interface RestoreOptions {
  prod: boolean
  dryRun: boolean
  json: boolean
  safetyCopy: boolean
  print: (line: string) => void
}

/** Open the copy and, but for a dry run, put it in place of everything the deployment holds. */
export async function restoreCopy(rootDir: string, file: string, { prod, dryRun, json, safetyCopy, print }: RestoreOptions): Promise<{ report: BackupRestoreReport, next: string[] }> {
  const path = resolve(rootDir, file)
  if (!existsSync(path)) throw refusal(`there is no ${file}.`, { code: 'backup-missing' })
  const privateKey = await privateKeyOf(rootDir, json)
  return inPrivateFolder(async (dir) => {
    const plain = join(dir, 'snapshot.zip')
    await open(path, plain, privateKey)
    const copy = await readSnapshot(plain, 'the copy', async (snapshot) => {
      const tables = await snapshot.tables()
      return { tables, files: snapshot.withFiles ? snapshot.files : null, queues: await queuesOf(snapshot, tables), ...await known(snapshot) }
    })
    print(contents(copy))
    const report: BackupRestoreReport = { tables: copy.tables, files: copy.files, safetyCopy: null, returned: null }
    if (dryRun) return { report, next: [] }

    const before = safetyCopy ? await copyBefore(rootDir, { prod, files: copy.files !== null, privateKey, print }) : undefined
    print(`[nuxt-backend] backup restore: replacing everything the ${prod ? 'production' : 'dev'} deployment holds…`)
    await runConvex(rootDir, ['import', ...deploymentFlags({ prod }), '--replace-all', '-y', plain], { timeout: SNAPSHOT_TIMEOUT_MS })
    const next = [...await startQueues(rootDir, prod, copy.queues, print), ...await nextSteps(rootDir, prod)]
    if (!before) return { report, next }

    if (copy.signingKeys.size > 0 && ![...copy.signingKeys].some(id => before.signingKeys.has(id))) await dropSigningKeys(rootDir, prod, print)
    const returned = returnedAccounts(copy, before)
    if (returned.length > 0) print(`[nuxt-backend] backup restore: ${returned.length} ${returned.length === 1 ? 'account is' : 'accounts are'} back that had been deleted since the copy was made: ${returned.join(', ')}. Erase again those whose owners asked for it.`)
    return { report: { ...report, safetyCopy: before.file, returned }, next }
  })
}

/** What a copy holds, on one line each. */
function contents({ tables, files }: { tables: readonly SnapshotTable[], files: number | null }): string {
  return ['[nuxt-backend] backup restore: the copy opens, and holds', ...tables.map(({ name, rows }) => `  ${String(rows).padStart(8)}  ${name}`), `  ${files === null ? 'no uploaded files: it was made without them' : `${files} uploaded ${files === 1 ? 'file' : 'files'}`}`].join('\n')
}

/** Copy what the deployment holds now, and keep what the restore compares with. Encrypted for the app's public keys, or for this private key's own where the app has none. */
async function copyBefore(rootDir: string, { prod, files, privateKey, print }: { prod: boolean, files: boolean, privateKey: string, print: (line: string) => void }): Promise<Known & { file: string }> {
  const publicKeys = readPublicKeys(rootDir)
  const file = copyName(rootDir, 'before-restore', prod)
  const { seen } = await makeCopy(rootDir, { prod, files, out: file, publicKeys: publicKeys?.length ? publicKeys : [await publicKeyOf(privateKey)] }, known)
  print(`[nuxt-backend] backup restore: what the deployment holds now is in ${file}, to undo this restore with`)
  return { file, ...seen! }
}

/**
 * Start each queue. Its row came with the copy, the run it had scheduled did
 * not, and a queue that says it is running ignores every job that asks it to:
 * emails, workflows and jobs would wait for good. Answers the commands for
 * those that did not start: the data is back, so the restore goes on.
 */
async function startQueues(rootDir: string, prod: boolean, queues: readonly Queue[], print: (line: string) => void): Promise<string[]> {
  const left: string[] = []
  for (const { component, name } of queues) {
    const flags = [...deploymentFlags({ prod }), '--component', component]
    const input = JSON.stringify({ name })
    try {
      await runConvex(rootDir, ['run', ...flags, 'lib:kick', input])
    }
    catch {
      left.push(`npx convex run ${flags.join(' ')} lib:kick '${input}'`)
    }
  }
  if (queues.length > left.length) print(`[nuxt-backend] backup restore: started ${queues.length - left.length} job ${queues.length - left.length === 1 ? 'queue' : 'queues'} again`)
  if (left.length > 0) print(`[nuxt-backend] backup restore: the data is back, but ${left.length} job ${left.length === 1 ? 'queue' : 'queues'} did not start, so what waits there stays there. Run what is listed next.`)
  return left
}

/**
 * Remove the session signing keys of a copy made under another `AUTH_SECRET`:
 * another deployment's, or this one's from before `env rotate`. They are
 * encrypted with it, so this deployment can't sign with them and nobody could
 * sign in. The next sign-in makes a new one.
 */
async function dropSigningKeys(rootDir: string, prod: boolean, print: (line: string) => void): Promise<void> {
  await runConvex(rootDir, ['run', ...deploymentFlags({ prod }), '--component', 'backend', 'signingKeys:retire', JSON.stringify({ keyVersion: Number.MAX_SAFE_INTEGER })])
  print('[nuxt-backend] backup restore: the copy was made under another AUTH_SECRET than this deployment has, so the next sign-in makes a new session signing key. Sign-in may be refused for up to ten minutes. An authenticator app works only under the AUTH_SECRET it was set up with.')
}

/** What a restore leaves to do: production's providers know what happened since the copy, and the checks find the rest. */
async function nextSteps(rootDir: string, prod: boolean): Promise<string[]> {
  const flags = prod ? ' --prod' : ''
  const sells = prod && setsOption(await backendFileOf(rootDir), 'billing')
  return [...(sells ? ['npx nuxt-backend billing resync --prod --yes'] : []), `npx nuxt-backend doctor --fix${flags}`]
}
