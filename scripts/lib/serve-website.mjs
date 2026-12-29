// The built website (website/.output), served on a free port for a check.

import { spawn } from 'node:child_process'
import { createServer } from 'node:net'

/** A free port on the loopback interface. */
function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer().once('error', reject).listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      server.close(() => resolve(port))
    })
  })
}

/** Serve the built site (website/.output) until `run` settles. */
export async function serveBuild(run) {
  const port = await freePort()
  const origin = `http://127.0.0.1:${port}`
  // fallow-ignore-next-line security-sinks -- this Node binary running the site this repository just built, no shell, fixed arguments; verified 2026-10-19
  const server = spawn(process.execPath, ['website/.output/server/index.mjs'], { env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', NITRO_PORT: String(port), NITRO_HOST: '127.0.0.1' }, stdio: ['ignore', 'ignore', 'pipe'] })
  // The playground's SSR logs that the build names no deployment: noise, unless the server never starts.
  let log = ''
  server.stderr.on('data', (chunk) => {
    log = `${log}${chunk}`.slice(-4000)
  })
  try {
    for (let attempt = 0; ; attempt++) {
      try {
        // fallow-ignore-next-line security-sinks -- the server started above, on 127.0.0.1 and a port this script picked; verified 2026-12-15
        await fetch(`${origin}/llms.txt`)
        break
      }
      catch (error) {
        if (attempt > 100 || server.exitCode !== null) throw new Error(`the built site never answered at ${origin}\n${log}`, { cause: error })
        await new Promise(resolve => setTimeout(resolve, 100))
      }
    }
    return await run(origin)
  }
  finally {
    server.kill()
  }
}
