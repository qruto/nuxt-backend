import { execFileSync, spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'
import { root } from './dev-deployment.mjs'

// An app's own Convex deployment on this machine, for a script that needs a
// real one: anonymous (no account, no keys) and kept in the app's folder, so
// it goes with it.

/** Convex's own CLI, as this checkout installs it. */
export const convexBin = join(root, 'node_modules/convex/bin/main.js')

/** How long the deployment may take to be ready, in ms. */
const READY_MS = 300_000

/** The environment of the caller with no deployment in it: a key or a name there would win over the local one. */
export const localEnv = { ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('CONVEX_'))), CONVEX_AGENT_MODE: 'anonymous' }

/**
 * The local deployment of the app in `app`, a folder with a `convex.json`
 * whose dependencies resolve.
 */
export function localConvex(app) {
  /** The running deployment, from the moment it is started: the script ends it however it ends itself. */
  let dev
  const convex = (args, options) => execFileSync(process.execPath, [convexBin, ...args], { cwd: app, env: localEnv, stdio: 'inherit', ...options })
  // On stdin, so no error line carries the value.
  const setEnv = (name, value) => convex(['env', 'set', name], { input: value, stdio: ['pipe', 'ignore', 'inherit'] })

  return {
    /**
     * Make the deployment. The first push fails, as the backend requires two
     * values nothing has set yet; `values` are set beside them.
     */
    create(values = {}) {
      try {
        convex(['dev', '--once', '--typecheck', 'disable'])
      }
      catch {
        console.log('The first push fails on the variables a new deployment lacks. Setting them.')
      }
      for (const [name, value] of Object.entries({ AUTH_SECRET: randomBytes(32).toString('base64'), SITE_URL: 'http://localhost:3000', ...values })) setEnv(name, value)
    },

    /**
     * Push, and keep the deployment running: a command on its own stops the
     * backend as it ends, and a scheduled function with it.
     */
    async start() {
      dev = spawn(process.execPath, [convexBin, 'dev', '--typecheck', 'disable'], { cwd: app, env: localEnv, stdio: ['ignore', 'pipe', 'pipe'] })
      let timer
      await new Promise((ready, fail) => {
        timer = setTimeout(() => fail(new Error('the deployment was not ready in time')), READY_MS)
        let output = ''
        let isReady = false
        for (const stream of [dev.stdout, dev.stderr]) {
          stream.on('data', (chunk) => {
            // What the functions log once it is ready is the script's to read, from the deployment.
            if (isReady) return
            process.stdout.write(chunk)
            output += chunk
            isReady = /Convex functions ready/.test(output)
            if (isReady) ready()
          })
        }
        dev.once('exit', code => fail(new Error(`convex dev ended early (${code})`)))
      }).finally(() => clearTimeout(timer))
    },

    /** Where the running deployment answers, and its admin key. */
    address() {
      const { ports, adminKey } = JSON.parse(readFileSync(join(app, '.convex/local/default/config.json'), 'utf8'))
      return { url: `http://127.0.0.1:${ports.cloud}`, siteUrl: `http://127.0.0.1:${ports.site}`, adminKey }
    },

    async stop() {
      if (!dev || dev.exitCode !== null || dev.signalCode !== null) return
      dev.kill('SIGINT')
      // One that hangs is ended for it.
      const force = setTimeout(() => dev.kill('SIGKILL'), 15_000)
      await once(dev, 'exit')
      clearTimeout(force)
    },
  }
}
