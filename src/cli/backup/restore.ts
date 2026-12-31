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
  return { accounts: await snapshot.values(ACCOUNTS, '_id'), signingKeys: await snapshot.values(SIGNING_KEYS, '_id') }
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
    const copy = await readSnapshot(plain, 'the copy', async snapshot => ({ tables: await snapshot.tables(), files: snapshot.withFiles ? snapshot.files : null, ...await known(snapshot) }))
    print(contents(copy))
    const report: BackupRestoreReport = { tables: copy.tables, files: copy.files, safetyCopy: null, returned: null }
    if (dryRun) return { report, next: [] }

    const before = safetyCopy ? await copyBefore(rootDir, { prod, files: copy.files !== null, privateKey, print }) : undefined
    print(`[nuxt-backend] backup restore: replacing everything the ${prod ? 'production' : 'dev'} deployment holds…`)
    await runConvex(rootDir, ['import', ...deploymentFlags({ prod }), '--replace-all', '-y', plain], { timeout: SNAPSHOT_TIMEOUT_MS })
    if (!before) return { report, next: await nextSteps(rootDir, prod) }

    if (copy.signingKeys.size > 0 && ![...copy.signingKeys].some(id => before.signingKeys.has(id))) await dropSigningKeys(rootDir, prod, print)
    const returned = returnedAccounts(copy, before)
    if (returned.length > 0) print(`[nuxt-backend] backup restore: ${returned.length} ${returned.length === 1 ? 'account is' : 'accounts are'} back that had been deleted since the copy was made: ${returned.join(', ')}. Erase again those whose owners asked for it.`)
    return { report: { ...report, safetyCopy: before.file, returned }, next: await nextSteps(rootDir, prod) }
  })
}

/** What a copy holds, on one line each. */
function contents({ tables, files }: { tables: readonly SnapshotTable[], files: number | null }): string {
  return ['[nuxt-backend] backup restore: the copy opens, and holds', ...tables.map(({ name, rows }) => `  ${String(rows).padStart(8)}  ${name}`), `  ${files === null ? 'no uploaded files: it was made without them' : `${files} uploaded ${files === 1 ? 'file' : 'files'}`}`].join('\n')
}

/** Copy what the deployment holds now, and keep what the restore compares with. Encrypted for the app's public keys, or for this private key's own where the app has none. */
async function copyBefore(rootDir: string, { prod, files, privateKey, print }: { prod: boolean, files: boolean, privateKey: string, print: (line: string) => void }): Promise<Known & { file: string }> {
  const publicKeys = readPublicKeys(rootDir)
  const file = copyName('before-restore', prod)
  const { seen } = await makeCopy(rootDir, { prod, files, out: file, publicKeys: publicKeys?.length ? publicKeys : [await publicKeyOf(privateKey)] }, known)
  print(`[nuxt-backend] backup restore: what the deployment holds now is in ${file}, to undo this restore with`)
  return { file, ...seen! }
}

/**
 * Remove the session signing keys that came with another deployment's copy.
 * They are encrypted with that deployment's `AUTH_SECRET`, so this one can't
 * sign with them and nobody could sign in. The next sign-in makes a new one.
 */
async function dropSigningKeys(rootDir: string, prod: boolean, print: (line: string) => void): Promise<void> {
  await runConvex(rootDir, ['run', ...deploymentFlags({ prod }), '--component', 'backend', 'keys:retire', JSON.stringify({ keyVersion: Number.MAX_SAFE_INTEGER })])
  print('[nuxt-backend] backup restore: the copy is from another deployment, so this one makes a session signing key of its own. Sign-in may be refused for up to ten minutes. An authenticator app works only under the AUTH_SECRET it was set up with.')
}

/** What a restore leaves to do: production's providers know what happened since the copy, and the checks find the rest. */
async function nextSteps(rootDir: string, prod: boolean): Promise<string[]> {
  const flags = prod ? ' --prod' : ''
  const sells = prod && setsOption(await backendFileOf(rootDir), 'billing')
  return [...(sells ? ['npx nuxt-backend billing resync --prod --yes'] : []), `npx nuxt-backend doctor --fix${flags}`]
}
