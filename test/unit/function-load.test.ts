import { readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { beforeAll, describe, expect, it } from 'vitest'

// What a Convex function loads before it runs. Each function starts by
// loading its file with everything the file imports, so a package imported
// at the top of a shared module is paid for by every query and mutation
// that never calls it. Bundled here as the platform does it (esbuild, split
// into chunks), then read from each entry through its static imports alone:
// what `import()` loads is left out.

const root = fileURLToPath(new URL('../..', import.meta.url))
const platformRequire = createRequire(createRequire(join(root, 'package.json')).resolve('convex/package.json'))
interface Output { bytes: number, entryPoint?: string, inputs: Record<string, unknown>, imports: Array<{ path: string, kind: string, external?: boolean }> }
/** The part of esbuild's API this test drives (it is the platform's dependency, not this repository's). */
type Bundle = (options: Record<string, unknown>) => Promise<{ metafile: { outputs: Record<string, Output> } }>
const { build } = platformRequire('esbuild') as { build: Bundle }

/** The packages an action loads when it calls the email provider's API. */
const EMAIL_SDK = ['postal-mime', 'resend', 'svix']

/** The packages each entry loads with its file, and the kilobytes of it all. */
async function loaded(entryPoints: string[]): Promise<Map<string, { packages: Set<string>, kb: number }>> {
  const { metafile: { outputs } } = await build({ absWorkingDir: root, entryPoints, bundle: true, splitting: true, write: false, metafile: true, format: 'esm', platform: 'browser', target: 'esnext', conditions: ['convex', 'module'], minifySyntax: true, minifyIdentifiers: true, keepNames: true, outdir: 'out', logLevel: 'silent' })
  return new Map(entryPoints.map((entry) => {
    const [start] = Object.entries(outputs).find(([, output]) => output.entryPoint === entry)!
    const chunks = new Set([start])
    for (const chunk of chunks) for (const { path, kind, external } of outputs[chunk]!.imports) if (kind === 'import-statement' && !external) chunks.add(path)
    const files = [...chunks].flatMap(chunk => Object.keys(outputs[chunk]!.inputs))
    return [entry, {
      packages: new Set(files.flatMap(file => [...file.matchAll(/node_modules\/((?:@[^/]+\/)?[^/]+)/g)].at(-1)?.[1] ?? [])),
      kb: [...chunks].reduce((sum, chunk) => sum + outputs[chunk]!.bytes, 0) / 1024,
    }]
  }))
}

describe('what a function loads before it runs', () => {
  const COMPONENT = 'src/convex/components/backend'
  const NOT_FUNCTIONS = new Set(['schema.ts', 'convex.config.ts'])
  const files = readdirSync(join(root, COMPONENT), { withFileTypes: true })
    .filter(entry => entry.isFile() && entry.name.endsWith('.ts') && !NOT_FUNCTIONS.has(entry.name))
    .map(entry => `${COMPONENT}/${entry.name}`)
  let component: Awaited<ReturnType<typeof loaded>>
  let app: Awaited<ReturnType<typeof loaded>>
  beforeAll(async () => {
    [component, app] = await Promise.all([loaded(files), loaded(['src/convex/server.ts'])])
  }, 60_000)

  it('no function of the component loads the email provider\'s SDK or the passkey verifier with its file', () => {
    expect(component.size).toBeGreaterThan(30)
    const heavy = [...component].flatMap(([file, { packages }]) => [...EMAIL_SDK, '@simplewebauthn/server'].filter(name => packages.has(name)).map(name => `${file}: ${name}`))
    expect(heavy).toEqual([])
  })

  it('the auth tables\' adapter, which every signed-in request calls, stays small', () => {
    const { packages, kb } = component.get(`${COMPONENT}/adapter.ts`)!
    expect([...packages]).not.toContain('zod')
    expect(kb).toBeLessThan(420)
  })

  it('an app\'s functions load no SDK of the email provider with their file', () => {
    const { packages } = app.get('src/convex/server.ts')!
    expect(EMAIL_SDK.filter(name => packages.has(name))).toEqual([])
    // Read right: what the app's file does load is in the list.
    expect([...packages]).toEqual(expect.arrayContaining(['better-auth', 'convex']))
  })
})
