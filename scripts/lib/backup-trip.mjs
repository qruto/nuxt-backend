// A copy and back on a real Convex backend, with made-up data: what the
// stand-in of test/unit/cli-backup.test.ts can't answer. That a snapshot holds
// the tables and the files of the components; that an import replaces them, and
// leaves the files alone for a copy without them; that the job queues run
// after it; and that people can still sign in, on this deployment and on
// another one.
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { text } from 'node:stream/consumers'

const LEAVING = 'delivered+leaving@resend.dev'
const MEMBER = 'delivered+member@resend.dev'
/** The queue every app has, the rate limiter's: it runs once a limit counts in the background. */
const QUEUE = 'backend/rateLimiter/batchWorker'
const HOUR = 3_600_000

/**
 * `app` is the running copy of templates/panels, with its sample data in it
 * and `owner` signed in. The functions are check-panels.mjs's own.
 */
export async function backupTrip({ app, env, owner, strip, expect, until, auth, signIn, call, local }) {
  // Not a synchronous one: the app's own output has to be read meanwhile, or it stops at a full pipe.
  const npx = async (...args) => {
    const child = spawn('npx', args, { cwd: app, env, stdio: ['ignore', 'pipe', 'pipe'] })
    const [stdout, stderr, status] = await Promise.all([text(child.stdout), text(child.stderr), new Promise(resolve => child.once('close', resolve))])
    return { status, stdout, stderr }
  }
  /** `npx nuxt-backend backup …`, and the document it prints. */
  const backup = async (...args) => {
    const { stdout, stderr } = await npx('nuxt-backend', 'backup', ...args, '--json')
    console.log(stderr.trim())
    try {
      return JSON.parse(stdout)
    }
    catch {
      throw new Error(`backup ${args[0]} printed no JSON: ${stdout.slice(0, 200)}`)
    }
  }
  const convex = async (...args) => {
    const { status, stdout, stderr } = await npx('convex', ...args)
    if (status !== 0) throw new Error(`convex ${args[0]} failed:\n${stderr.trim()}`)
    return stdout
  }
  const token = async () => (await auth('/convex/token')).token
  /** The strip, and whether its first picture loads. */
  const drawn = async () => {
    const { value } = await call('strips:list', await token())
    const found = value?.find(each => each.idea === strip)
    const url = found?.panels[0]?.url
    return { id: found?._id, picture: Boolean(url) && (await local(url)).ok }
  }

  /** The row that says whether the queue runs. */
  const queue = async () => JSON.parse((await convex('data', '--component', QUEUE, 'workers', '--format', 'jsonl')).trim().split('\n')[0])
  /** How many turns it has taken: a number JSON can't hold, printed as `347n`. */
  const turns = async () => Number((await convex('data', '--component', QUEUE, 'workerState', '--format', 'jsonl')).match(/"generation": ?(\d+)n/)[1])

  const { data: setup } = await backup('init')
  expect('`backup init` writes a workflow and a key pair', setup.key === 'created' && setup.files.includes('.github/workflows/backup.yml') && setup.files.includes('backup.pub'), setup)
  const before = await drawn()
  expect('the strip\'s picture loads', before.picture, before)

  // None of the package's own limits counts in the background, so a first update is put in by hand.
  await convex('run', '--component', 'backend/rateLimiter', 'lib:enqueueUpdates', JSON.stringify({ updates: [{ kind: 'reset', name: 'backupTrip' }] }))
  // A queue that says it runs, while its run is only due in an hour: what a copy made during a job holds.
  const { name, workQuery, workerMutation } = await until('the queue to rest', async () => {
    const row = await queue()
    return row.status.kind === 'idle' && row
  })
  await convex('run', '--component', QUEUE, 'lib:ping', JSON.stringify({ name, workQuery, workerMutation, config: { debounceMs: HOUR } }))
  const busy = await queue()
  expect('a queue is running when the copy is made', busy.status.kind === 'running', busy)

  const whole = await backup('create', '--files', '--out', 'whole.zip.age')
  const rows = await backup('create', '--out', 'rows.zip.age')
  expect('`backup create` writes a copy, with files and without', whole.ok && rows.ok && whole.data.bytes > rows.data.bytes, [whole, rows])
  for (const file of ['whole.zip.age', 'rows.zip.age']) {
    const copy = readFileSync(join(app, file), 'latin1')
    expect(`nothing in ${file} can be read`, copy.startsWith('age-encryption.org/') && !copy.includes('resend.dev') && !copy.includes('documents.jsonl'), copy.slice(0, 80))
  }
  const { data: held } = await backup('restore', 'whole.zip.age', '--dry-run')
  expect('the copy holds the app\'s tables, the package\'s and the files', ['strips', 'backend/user', 'backend/jwks'].every(table => held?.tables.some(({ name }) => name === table)) && held.files > 0, held)

  // Someone deletes the strip, pictures and all, and an account goes.
  await call('strips:remove', await token(), { id: before.id }, 'mutation')
  await convex('run', '--component', 'backend', 'adapter:deleteOne', JSON.stringify({ input: { model: 'user', where: [{ field: 'email', value: LEAVING }] } }))
  const lost = await drawn()
  expect('the strip is gone', lost.id === undefined, lost)

  const restored = await backup('restore', 'whole.zip.age')
  expect('`backup restore` puts the copy back, and names the account that had been deleted', restored.ok && restored.data.returned?.length === 1, restored)
  expect('what was there before is in an encrypted copy of its own', existsSync(join(app, restored.data.safetyCopy ?? '-')), restored)
  // It stays running for the hour the copy says, so what shows is that it takes turns.
  const taken = await turns()
  await until('the queue to run again after the restore', async () => await turns() > taken)
  expect('the queue the copy says is running does run', true)
  const back = await drawn()
  expect('the owner is still signed in, and the strip is back with its picture', back.id === before.id && back.picture, back)
  await signIn(owner)
  const again = await drawn()
  expect('a new sign-in reads it too', again.id === before.id && again.picture, again)

  const without = await backup('restore', 'rows.zip.age', '--no-safety-copy')
  expect('a copy without files restores', without.ok, without)
  // Who signed in since the copy was made is signed out by it.
  await signIn(owner)
  const kept = await drawn()
  expect('and leaves the deployment\'s files alone', kept.id === before.id && kept.picture, kept)

  // Another deployment: one with an AUTH_SECRET, and so a signing key, of its own.
  await convex('env', 'set', 'AUTH_SECRET', randomBytes(32).toString('base64'))
  await convex('run', '--component', 'backend', 'keys:retire', JSON.stringify({ keyVersion: Number.MAX_SAFE_INTEGER }))
  await signIn(MEMBER)
  expect('the deployment signs sessions under its own secret', Boolean(await token()))
  const foreign = await backup('restore', 'rows.zip.age')
  expect('another deployment\'s copy restores', foreign.ok, foreign)
  await signIn(MEMBER)
  expect('and people sign in, although its signing key can\'t be read here', Boolean(await token()))
}
