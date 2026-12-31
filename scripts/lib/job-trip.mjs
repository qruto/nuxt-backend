// Jobs that cost credits, on a real Convex backend: what the tests' stand-in
// runs in one process. That the queue inside the package's component picks a
// job and its workflow runs each step, that the credits are charged once, and
// that a job which fails gives them back. The playground's prepared models
// draw, so no key is needed.
import { appCli } from './app-cli.mjs'

/** On the free plan, with the credits for one strip and no more (backend/samplePeople.ts). */
const FREE = 'delivered+free@resend.dev'
const COST = 30

/** `app` is the running copy of templates/panels with its sample data in it. The functions are check-panels.mjs's own. */
export async function jobTrip({ app, env, expect, until, auth, signIn, call }) {
  const { convex } = appCli({ app, env })
  await signIn(FREE)
  const { user } = await auth('/get-session')
  const { token } = await auth('/convex/token')
  const ask = async (path, args, kind) => {
    const answer = await call(path, token, args, kind)
    if (answer.status !== 'success') throw new Error(`${path} answered ${JSON.stringify(answer)}`)
    return answer.value
  }
  const credits = async () => (await ask('backend:getCredits')).meters[0].balance
  /** A new strip on its way: its id, and its job's. */
  const draw = async (idea) => {
    const id = await ask('strips:create', { idea }, 'mutation')
    await ask('strips:generate', { id }, 'mutation')
    return { id, jobId: (await ask('strips:get', { id })).jobId }
  }
  const ended = jobId => until('the job to end', async () => {
    const job = await ask('jobs:getJob', { jobId })
    return ['done', 'failed', 'canceled'].includes(job?.status) && job
  })

  const before = await credits()
  expect('the free plan has the credits for one strip', before === COST, before)

  // Its strip goes while it is drawn, so its next step fails.
  const lost = await draw('A lighthouse forgets its lamp')
  await until('the job to be charged', async () => await credits() === 0)
  await convex('run', 'strips:forgetFor', JSON.stringify({ userId: user.id }))
  const failed = await ended(lost.jobId)
  expect('a job whose step fails is a failed job', failed.status === 'failed', failed)
  await until('its credits to come back', async () => await credits() === COST)
  expect('and its credits come back', true)

  const drawn = await draw('A lighthouse finds its lamp')
  const done = await ended(drawn.jobId)
  const strip = await ask('strips:get', { id: drawn.id })
  expect('the next one draws its three panels', done.status === 'done' && strip.status === 'ready' && strip.panels.length === 3, [done, strip])
  const after = await credits()
  expect('and is charged once', after === 0, after)
}
