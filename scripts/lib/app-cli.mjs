// The commands a check runs inside the app it started, with the app's own
// environment. Not synchronous ones: the app's output has to be read
// meanwhile, or it stops at a full pipe.
import { spawn } from 'node:child_process'
import { text } from 'node:stream/consumers'

export function appCli({ app, env }) {
  /** `npx …`: its status and what it printed. */
  const npx = async (...args) => {
    const child = spawn('npx', args, { cwd: app, env, stdio: ['ignore', 'pipe', 'pipe'] })
    const [stdout, stderr, status] = await Promise.all([text(child.stdout), text(child.stderr), new Promise(resolve => child.once('close', resolve))])
    return { status, stdout, stderr }
  }
  /** `npx convex …`: what it printed, or an error with why it failed. */
  const convex = async (...args) => {
    const { status, stdout, stderr } = await npx('convex', ...args)
    if (status !== 0) throw new Error(`convex ${args[0]} failed:\n${stderr.trim()}`)
    return stdout
  }
  return { npx, convex }
}
