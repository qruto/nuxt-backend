import { defineCommand } from 'citty'
import { deployKeyType } from '../../deployment'
import { holdTarget, type Outcome, withContract } from '../contract'
import { CommandFailure, refusal } from '../failure'
import { copyName, makeCopy } from './copy'
import { PUBLIC_KEYS_FILE, readPublicKeys } from './keys'
import { type BackupRestoreReport, restoreCopy } from './restore'
import { type BackupInitReport, initBackups } from './workflow'

/** What `backup create` made. */
export interface BackupCreateReport {
  /** The encrypted copy, relative to the app's root. */
  file: string
  /** Its size; `null` under `--dry-run`. */
  bytes: number | null
  /** Whether it holds the files people uploaded. */
  files: boolean
  /** How many public keys it is encrypted for: any one of their private keys opens it. */
  keys: number
}

const init = withContract('backup init', {
  sideEffects: ['writes project files'],
  data: '`{ files, key }`. `files` lists the files it wrote. `key` is `created`, `found` or `elsewhere`: where the private key is, never its value',
  exitCodes: { 3: 'the workflow needs a lockfile that git doesn\'t have' },
}, {
  meta: { name: 'init', description: 'Set up a weekly copy: write a GitHub Actions workflow that exports production, encrypts it and keeps it for five weeks, with a key pair. The private key goes to .env.local alone. Safe to run again' },
  args: {
    files: { type: 'boolean', description: 'Copy the files people uploaded too, each week', default: false },
  },
  async run({ args, rootDir, dryRun, print }): Promise<Outcome<BackupInitReport>> {
    const { report, errors, next } = await initBackups(rootDir, { files: args.files, dryRun, print })
    if (report.key === 'created' && !dryRun) print('[nuxt-backend] backup init: put BACKUP_PRIVATE_KEY from .env.local in your password manager now. Without it nobody can open a copy, you included.')
    return { data: report, errors, next }
  },
})

/** On GitHub's machine nobody is signed in to Convex, so what is missing is the secret, and that is what to say. */
function refuseWithoutSecret(prod: boolean): void {
  const { GITHUB_ACTIONS, CONVEX_SELF_HOSTED_ADMIN_KEY } = process.env
  if (prod && GITHUB_ACTIONS === 'true' && deployKeyType() === null && !CONVEX_SELF_HOSTED_ADMIN_KEY) {
    throw new CommandFailure({ code: 'backup-deploy-key', message: 'the workflow has no deploy key: add one for production to the repository\'s secrets as BACKUP_DEPLOY_KEY.', fix: 'npx convex deployment token create backup --prod | gh secret set BACKUP_DEPLOY_KEY', kind: 'person' })
  }
}

const create = withContract('backup create', {
  sideEffects: ['writes project files'],
  data: '`{ file, bytes, files, keys }`. `file` is the encrypted copy, `files` says whether uploads are in it, and `keys` counts the public keys it is encrypted for',
  exitCodes: { 3: 'it needs a sign-in to Convex, or the workflow its deploy key' },
}, {
  meta: { name: 'create', description: 'Make one encrypted copy of a deployment\'s data: export it, check it, and encrypt it for the keys in backup.pub. It never leaves an unencrypted one' },
  args: {
    prod: { type: 'boolean', description: 'Copy the production deployment', default: false },
    files: { type: 'boolean', description: 'Copy the files people uploaded too', default: false },
    out: { type: 'string', description: 'The file to write; backup-<deployment>-<date>-<time>.zip.age without it' },
  },
  async run({ args, rootDir, dryRun, print }): Promise<Outcome<BackupCreateReport>> {
    const { prod, files } = args
    refuseWithoutSecret(prod)
    await holdTarget(rootDir, prod)
    const publicKeys = readPublicKeys(rootDir)
    if (!publicKeys?.length) throw refusal(`there is no public key in ${PUBLIC_KEYS_FILE} to encrypt the copy for, and a copy is never written without one.`, { code: 'backup-key', fix: 'npx nuxt-backend backup init' })
    const out = args.out || copyName(rootDir, 'backup', prod)
    const planned = { file: out, bytes: null, files, keys: publicKeys.length }
    print(`[nuxt-backend] backup create: ${dryRun ? 'would copy' : 'copying'} the ${prod ? 'production' : 'dev'} deployment${files ? ' with its files' : ''} to ${out}`)
    if (dryRun) return { data: planned }
    const { bytes } = await makeCopy(rootDir, { prod, files, out, publicKeys })
    print(`[nuxt-backend] backup create: wrote ${out}, encrypted`)
    return { data: { ...planned, bytes } }
  },
})

const restore = withContract('backup restore', {
  sideEffects: ['writes the dev deployment', 'writes project files'],
  byFlag: { '--prod --yes': ['writes production', 'writes project files'] },
  confirms: 'everything it holds is replaced with what the copy holds',
  data: '`{ tables: [{ name, rows }], files, safetyCopy, returned, stoppedWorkflows }`. `files` counts the uploads in the copy, and is `null` for a copy made without them. `safetyCopy` is the encrypted copy of what was there before. `returned` lists the ids of accounts deleted since the copy was made, which are back. `stoppedWorkflows` lists the workflows that were under way and can\'t go on here, as `{ name, runs }`, and is `null` when the app was not asked',
  exitCodes: {
    1: 'the copy is damaged, or Convex refused the import',
    3: 'it needs the private key, `BACKUP_PRIVATE_KEY`, or a sign-in to Convex',
  },
}, {
  meta: { name: 'restore', description: 'Put a copy back in place of everything a deployment holds: open it, check it, copy what is there now, then import. --dry-run opens and checks it, and changes nothing' },
  args: {
    'file': { type: 'positional', description: 'The encrypted copy', required: true },
    'prod': { type: 'boolean', description: 'Restore the production deployment', default: false },
    'safety-copy': { type: 'boolean', description: 'First make an encrypted copy of what the deployment holds now', negativeDescription: 'Restore without first copying what the deployment holds now', default: true },
    'dry-run': { type: 'boolean', description: 'Open and check the copy, say what it holds, and change nothing', default: false },
  },
  async run({ args, rootDir, json, dryRun, print }): Promise<Outcome<BackupRestoreReport>> {
    const { report, next } = await restoreCopy(rootDir, args.file, { prod: args.prod, dryRun, json, safetyCopy: args['safety-copy'], print })
    return { data: report, next }
  },
})

export const backup = defineCommand({
  meta: { name: 'backup', description: 'Encrypted copies of the database: one each week, and the way back' },
  subCommands: { init, create, restore },
})
