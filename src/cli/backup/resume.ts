import { BACKEND_MODULE } from '../../backend-file'
import { runConvex } from '../../convex-cli'
import { deploymentFlags } from '../../env-push'
import type { Snapshot, SnapshotTable } from './snapshot'

// What a restore starts again. A copy holds rows alone: the calls that were
// scheduled are not in it, and the function handles its rows keep are good
// only in the deployment that made them. So the queues are started here, the
// package's own rows get new handles from the app's `resumeAfterRestore`
// (data/restored.ts), and the workflows neither can help are named.

/** Where `@convex-dev/batch-worker` keeps its queues: the workpool, the workflows, the emails and the rate limiter each nest one. */
const QUEUES = /(?:^|\/)batchWorker\/workers$/
/** Where `@convex-dev/workflow` keeps its workflows. */
const WORKFLOWS = /(?:^|\/)workflows$/
/** The row of the package's job queue. */
const JOB_QUEUE = 'backend/jobQueue'
const RESUME = `${BACKEND_MODULE}:resumeAfterRestore`

/** A queue that runs jobs: the component that keeps it, such as `workflow/workpool/batchWorker`, and its name there. */
export interface Queue {
  component: string
  name: string
}

/** Workflows under way in a copy: their function, the handle they call it by, and how many there are. */
interface Runs {
  name: string
  handle: string
  runs: number
}

/** Workflows that can't go on in the deployment they were put back in. */
export interface StoppedWorkflow {
  /** The workflow's function, as `module:name`. */
  name: string
  /** How many runs of it stopped. */
  runs: number
}

/** What a copy says was under way when it was made. */
export interface UnderWay {
  queues: Queue[]
  workflows: Runs[]
}

/**
 * What has each kind of queue put its own functions in the queue's row
 * again, by the name it gives the queue: the workpool, the aggregate and
 * the rate limiter. A queue started without it would look for functions of
 * the deployment the copy is from.
 */
export const QUEUE_OWNERS: Readonly<Record<string, readonly [fn: string, args: Record<string, unknown>]>> = {
  main: ['loop:main', {}],
  ops: ['worker:pingWorker', {}],
  rateLimiter: ['lib:enqueueUpdates', { updates: [] }],
}

/** The queues, but for one the app had stopped itself. */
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

/** The function the job queue has each of its workflows call at the end; `undefined` in a copy without a queue. */
async function jobsEnd(snapshot: Snapshot, tables: readonly SnapshotTable[]): Promise<unknown> {
  if (!tables.some(({ name }) => name === JOB_QUEUE)) return undefined
  for await (const { wake } of snapshot.documents(JOB_QUEUE)) return wake
}

/** The workflows without a result. One a job runs on is left out: the job queue ends that job itself, and gives its credits back. */
async function workflowsOf(snapshot: Snapshot, tables: readonly SnapshotTable[]): Promise<Runs[]> {
  const jobs = await jobsEnd(snapshot, tables)
  const ofJob = (onComplete: unknown) => jobs !== undefined && (onComplete as { fnHandle?: unknown } | undefined)?.fnHandle === jobs
  const found = new Map<string, Runs>()
  for (const { name: table } of tables.filter(({ name }) => WORKFLOWS.test(name))) {
    for await (const { name, workflowHandle, runResult, onComplete } of snapshot.documents(table)) {
      // The app may have a table that shares the name.
      if (runResult !== undefined || typeof workflowHandle !== 'string' || ofJob(onComplete)) continue
      const key = JSON.stringify([name, workflowHandle])
      found.set(key, { name: String(name), handle: workflowHandle, runs: (found.get(key)?.runs ?? 0) + 1 })
    }
  }
  return [...found.values()]
}

/** What was under way when the copy was made. */
export async function underWay(snapshot: Snapshot, tables: readonly SnapshotTable[]): Promise<UnderWay> {
  return { queues: await queuesOf(snapshot, tables), workflows: await workflowsOf(snapshot, tables) }
}

/** Have what runs a queue put its functions in the queue's row again. Answers whether it did. */
async function renewQueue(rootDir: string, flags: readonly string[], { component, name }: Queue): Promise<boolean> {
  const owner = component.replace(/\/?batchWorker$/, '')
  const [fn, args] = QUEUE_OWNERS[name] ?? []
  if (!fn || !owner) return false
  return await runConvex(rootDir, ['run', ...flags, '--component', owner, fn, JSON.stringify(args)]).then(() => true, () => false)
}

const queuesText = (count: number) => `${count} job ${count === 1 ? 'queue' : 'queues'}`

/**
 * Start each queue. Its row came with the copy, the run it had scheduled did
 * not, and a queue that says it is running ignores every job that asks it to:
 * emails, workflows and jobs would wait for good. Answers the commands for
 * those that did not start: the data is back, so the restore goes on.
 */
export async function startQueues(rootDir: string, prod: boolean, queues: readonly Queue[], print: (line: string) => void): Promise<string[]> {
  const left: string[] = []
  /** The ones that may still hold the handles of the copy's deployment. */
  let asCopied = 0
  const flags = deploymentFlags({ prod })
  for (const queue of queues) {
    const { component, name } = queue
    const input = JSON.stringify({ name })
    const renewed = await renewQueue(rootDir, flags, queue)
    try {
      await runConvex(rootDir, ['run', ...flags, '--component', component, 'lib:kick', input])
      if (!renewed) asCopied++
    }
    catch {
      left.push(`npx convex run ${[...flags, '--component', component].join(' ')} lib:kick '${input}'`)
    }
  }
  const started = queues.length - left.length
  if (started > 0) print(`[nuxt-backend] backup restore: started ${queuesText(started)} again${asCopied > 0 ? `. In another deployment than the copy's, ${asCopied} of them ${asCopied === 1 ? 'runs' : 'run'} only once the next job is added` : ''}`)
  if (left.length > 0) print(`[nuxt-backend] backup restore: the data is back, but ${queuesText(left.length)} did not start, so what waits there stays there. Run what is listed next.`)
  return left
}

/**
 * Have the app give the package's rows its own function handles and start
 * its AI jobs, and find the workflows that can't go on: one goes on only
 * where its function has the handle its row holds. `stopped` is `null`, with
 * the command to run, when the app did not answer.
 */
export async function resume(rootDir: string, prod: boolean, workflows: readonly Runs[], print: (line: string) => void): Promise<{ stopped: StoppedWorkflow[] | null, left: string[] }> {
  const flags = deploymentFlags({ prod })
  const names = [...new Set(workflows.map(({ name }) => name))]
  let handles: Array<string | null>
  try {
    const { stdout } = await runConvex(rootDir, ['run', ...flags, RESUME, JSON.stringify({ workflows: names })])
    handles = (JSON.parse(stdout) as { workflows: Array<string | null> }).workflows
  }
  catch {
    print(`[nuxt-backend] backup restore: the data is back, but ${RESUME} did not run. In another deployment than the copy's, AI jobs then wait and accounts with a chat can't be erased. Run what is listed next.`)
    return { stopped: null, left: [`npx convex run ${[...flags, RESUME].join(' ')}`] }
  }
  const runs = new Map<string, number>()
  for (const flow of workflows) if (handles[names.indexOf(flow.name)] !== flow.handle) runs.set(flow.name, (runs.get(flow.name) ?? 0) + flow.runs)
  const stopped = [...runs].map(([name, count]) => ({ name, runs: count }))
  if (stopped.length > 0) print(`[nuxt-backend] backup restore: these workflows were under way, and can't go on in another deployment than the copy's: ${stopped.map(({ name, runs: count }) => `${name} (${count})`).join(', ')}. Start again the ones you still need.`)
  return { stopped, left: [] }
}
