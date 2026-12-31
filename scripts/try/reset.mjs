#!/usr/bin/env node
/**
 * `pnpm try:reset` — start the try kit over: every table of the playground's
 * local deployment emptied (the scopes `pnpm db:reset` knows: the app's, the
 * backend component's and the email component's) but the session signing
 * keys, and its sample data loaded again. Polar's sandbox keeps its customers
 * and orders: archive them in its dashboard for a clean slate.
 *
 * It works beside a running `pnpm try`, on its deployment, or on its own:
 * then it runs `convex dev` for as long as it takes. Like `pnpm try`, it acts on the local deployment `templates/panels/.env.local`
 * names and refuses any other.
 */
import { spawn } from 'node:child_process'
import { resetDeployment, resetPlan } from '../db-reset.mjs'
import { bin, childEnv, convexRun, deploymentAnswers, deploymentRefusal, foreignPortsMessage, localPorts, portHolder, scrubDeploymentEnv, waitFor, panelsDir, panelsEnv } from './kit.mjs'

const log = line => console.log(`\x1B[36m[try:reset]\x1B[0m ${line}`)

async function main() {
  const env = panelsEnv()
  const refusal = deploymentRefusal(env)
  if (refusal) throw new Error(refusal)
  if (!env.CONVEX_DEPLOYMENT) throw new Error('templates/panels/.env.local names no local deployment yet: `pnpm try` provisions one.')
  const ports = localPorts(env)
  if (!ports) throw new Error('templates/panels/.env.local does not say where the local deployment listens (CONVEX_URL).')
  scrubDeploymentEnv()
  const holder = await portHolder(env)
  if (holder === 'foreign') throw new Error(foreignPortsMessage(env))

  const site = `http://127.0.0.1:${ports.site}`
  const stops = []
  try {
    if (holder === 'down' || !await deploymentAnswers(site).catch(() => false)) {
      log('Starting the local deployment for the reset…')
      // fallow-ignore-next-line security-sinks -- the repository's own convex binary, no shell, fixed arguments; verified 2026-10-19
      const convexDev = spawn(bin('convex'), ['dev', '--typecheck', 'disable', '--tail-logs', 'disable'], { cwd: panelsDir, env: childEnv(), stdio: ['ignore', 'ignore', 'inherit'], detached: true })
      stops.push(() => new Promise((done) => {
        convexDev.once('exit', done)
        process.kill(-convexDev.pid, 'SIGINT')
      }))
      await waitFor(() => deploymentAnswers(site), { timeoutMs: 300_000, what: 'the local deployment' })
    }

    log('Emptying every table of the local deployment…')
    resetDeployment(await resetPlan(), { env: childEnv(), cwd: panelsDir, deploymentArgs: [] }, () => {})
    await convexRun('sample:load')
    log('Reset complete: the sample data is as `pnpm try` first loaded it.')
  }
  finally {
    for (const stop of stops.reverse()) await stop()
  }
}

main().catch((error) => {
  console.error(`\x1B[31m[try:reset]\x1B[0m ${error.message}`)
  process.exit(1)
})
