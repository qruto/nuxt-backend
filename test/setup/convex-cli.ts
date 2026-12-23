import { parse } from 'node:path'
import { vi } from 'vitest'

// No unit test runs the real Convex CLI. `resolveConvexCli` falls back to this
// package's own `convex`, so in a temp dir without one `doctor` used to start
// it: it acts on whatever deployment the shell names, and one whose directory
// is removed while it starts never ends. Here that fallback is refused, which
// the callers read as "no deployment reachable". A test that needs a CLI
// writes a fake one into its directory (test/unit/convex-cli.test.ts), or
// mocks the module itself.
vi.mock('#hub/convex-cli', async (importOriginal) => {
  const actual = await importOriginal<typeof import('#hub/convex-cli')>()
  // What a directory without a `convex` of its own gets.
  const real = actual.resolveConvexCli(parse(process.cwd()).root)
  const refuseReal = <Args extends unknown[], Result>(run: (rootDir: string, ...args: Args) => Promise<Result>) => (rootDir: string, ...args: Args): Promise<Result> =>
    real && actual.resolveConvexCli(rootDir) === real
      ? Promise.reject(new Error(`A unit test ran the real Convex CLI in ${rootDir}: give it a fake \`convex\`, or mock src/convex-cli.`))
      : run(rootDir, ...args)
  return { ...actual, runConvex: refuseReal(actual.runConvex), spawnConvex: refuseReal(actual.spawnConvex) }
})
