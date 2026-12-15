import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { definesStream } from '../../src/backend-sources'
import { convexConfigFinding, fixConvexConfig, readConvexConfigDrift } from '../../src/convex-config'
import { FORWARDED_ENV } from '../../src/convex/core/forwarded-env'
import { readBackendHealth } from '../../src/devtools/health'
import { MANAGED_FILE_TEMPLATES } from '../../src/templates'

// The convex-config check and its fix, over an app's own files. What an
// app should mount is read from the managed convex.config.ts. Most cases
// are of an app's own `convex.config.ts`, the managed one without its
// marker line: each starts from that text and takes something away,
// including the shapes a real file takes: a BOM, CRLF line ends, comments,
// branches, a syntax error.

const MANAGED_CONFIG = MANAGED_FILE_TEMPLATES['convex.config.ts']
const MANAGED_HTTP = MANAGED_FILE_TEMPLATES['http.ts']
const CONFIG = MANAGED_CONFIG.slice(MANAGED_CONFIG.indexOf('\n') + 1)
const HTTP = MANAGED_HTTP
/** An app's own file that forwards the component's env by name, as 0.6 wrote it: every name the component declares. */
const FORWARDING = CONFIG.replace('app.use(backend, { env: forwardEnv(app.env) })', `app.use(backend, {\n  env: {\n${FORWARDED_ENV.map(name => `    ${name}: app.env.${name},\n`).join('')}  },\n})`)

/** The mounts the file lacks after a fix: none, once it restored them. */
async function missingMountsAfterFix() {
  return (await readConvexConfigDrift(root)).missingMounts
}

let root: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'nuxt-backend-convex-config-'))
  mkdirSync(join(root, 'backend'))
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

function write(file: string, contents: string) {
  writeFileSync(join(root, 'backend', file), contents)
}

function read(file: string) {
  return readFileSync(join(root, 'backend', file), 'utf-8')
}

/** The template without one mount: its import line and its `app.use` line. */
function withoutMount(code: string, name: string) {
  return code.split('\n').filter(line => !line.startsWith(`import ${name} from`) && line !== `app.use(${name})`).join('\n')
}

/** Install a stand-in `@convex-dev/crons` in the app, as `npm install` would. */
function installCrons() {
  mkdirSync(join(root, 'node_modules/@convex-dev/crons'), { recursive: true })
  writeFileSync(join(root, 'node_modules/@convex-dev/crons/package.json'), '{ "name": "@convex-dev/crons", "version": "0.2.3" }\n')
}

/** A backend file that schedules jobs at runtime, so the optional crons component is needed. */
const DIGEST = 'import { Crons } from \'@convex-dev/crons\'\nimport { components } from \'./_generated/api\'\nexport const schedules = new Crons(components.crons)\n'

describe('convex-config on the 0.7 layout', () => {
  it('passes for the managed files as they are', async () => {
    write('backend.ts', 'export * from \'nuxt-backend/api\'\n')
    write('convex.config.ts', MANAGED_CONFIG)
    write('http.ts', MANAGED_HTTP)
    expect(await readConvexConfigDrift(root)).toMatchObject({ missingMounts: [], staleForwards: [], unreadable: [] })
    expect(await convexConfigFinding(root)).toMatchObject({ status: 'pass' })
    expect(await fixConvexConfig(root)).toEqual([])
  })

  it('measures an app\'s own convex.config.ts against the managed file, and mounts what it lacks', async () => {
    write('convex.config.ts', withoutMount(MANAGED_CONFIG, 'workpool'))
    write('http.ts', MANAGED_HTTP)
    expect(await readConvexConfigDrift(root)).toMatchObject({ missingMounts: ['@convex-dev/workpool/convex.config'] })
    expect(await convexConfigFinding(root)).toMatchObject({ status: 'warn', message: expect.stringContaining('does not mount workpool') })
    expect(await fixConvexConfig(root)).toEqual(['backend/convex.config.ts: mounted workpool'])
    expect(await readConvexConfigDrift(root)).toMatchObject({ missingMounts: [] })
  })
})

describe('convex-config of an app\'s own', () => {
  it('passes for the scaffold as it is', async () => {
    write('convex.config.ts', CONFIG)
    write('http.ts', HTTP)
    expect(await convexConfigFinding(root)).toMatchObject({ status: 'pass' })
    expect(await fixConvexConfig(root)).toEqual([])
  })

  it('warns about a mount the scaffold has and the app lacks, and the fix restores the scaffold\'s file', async () => {
    write('convex.config.ts', withoutMount(withoutMount(CONFIG, 'workpool'), 'workflow'))
    write('http.ts', HTTP)
    const reported = await convexConfigFinding(root)
    expect(reported).toMatchObject({ status: 'warn', fixHint: expect.stringContaining('doctor --fix') })
    expect(reported.message).toContain('does not mount workflow, workpool')
    expect(await fixConvexConfig(root)).toEqual(['backend/convex.config.ts: mounted workflow, workpool'])
    expect(await missingMountsAfterFix()).toEqual([])
    // Written through a temporary file, which is gone.
    expect(readdirSync(join(root, 'backend')).filter(file => file.endsWith('.tmp'))).toEqual([])
  })

  it('fails when a backend file already uses a component it does not mount', async () => {
    write('convex.config.ts', withoutMount(CONFIG, 'rateLimiter'))
    write('http.ts', HTTP)
    write('counts.ts', 'import { components } from \'./_generated/api\'\nexport const counter = components.rateLimiter\n')
    const reported = await convexConfigFinding(root)
    expect(reported.status).toBe('fail')
    expect(reported.message).toContain('rateLimiter is needed by a backend file')
  })

  // The one helper still public that reads mounts off `components`; the rest are defineBackend's own since 0.7.0.
  it.each([
    ['setupBilling', 'nuxt-backend/billing', 'backend'],
  ])('fails when a backend file calls %s without the mount it reads', async (helper, from, mount) => {
    write('convex.config.ts', withoutMount(CONFIG, mount))
    write('http.ts', HTTP)
    expect(await convexConfigFinding(root)).toMatchObject({ status: 'warn' })
    // The helper reads the mount off the `components` object it is passed.
    write('uses.ts', `import { ${helper} } from '${from}'\nimport { components } from './_generated/api'\nexport const used = ${helper}(components)\n`)
    const reported = await convexConfigFinding(root)
    expect(reported.status).toBe('fail')
    expect(reported.message).toContain(`${mount} is needed by a backend file`)
    expect(await fixConvexConfig(root)).toEqual([`backend/convex.config.ts: mounted ${mount}`])
    expect(await missingMountsAfterFix()).toEqual([])
  })

  it('expects the optional crons component only once a backend file imports Crons from it', async () => {
    installCrons()
    write('convex.config.ts', CONFIG)
    write('http.ts', HTTP)
    expect(await convexConfigFinding(root)).toMatchObject({ status: 'pass' })
    write('digest.ts', DIGEST)
    expect(await convexConfigFinding(root)).toMatchObject({ status: 'fail', message: expect.stringContaining('does not mount crons') })
    expect(await fixConvexConfig(root)).toEqual(['backend/convex.config.ts: mounted crons'])
    const fixed = read('convex.config.ts')
    expect(fixed).toContain('import workpool from \'@convex-dev/workpool/convex.config\'\nimport crons from \'@convex-dev/crons/convex.config\'\n')
    expect(fixed).toContain('app.use(workpool)\napp.use(crons)\n')
    expect(await convexConfigFinding(root)).toMatchObject({ status: 'pass' })
  })

  it('expects the streaming component only once a backend file defines an ai.stream', async () => {
    write('convex.config.ts', CONFIG)
    write('http.ts', HTTP)
    // The setup alone streams nothing, and neither does a comment or an agent of the AI SDK.
    write('backend.ts', 'import { defineBackend } from \'nuxt-backend/server\'\nexport const backend = defineBackend({ ai: {} })\n// const echo = backend.ai.stream({ name: \'echo\' })\nexport const other = agent.stream({ prompt: \'Hi\' })\n')
    expect(await convexConfigFinding(root)).toMatchObject({ status: 'pass' })
    write('echo.ts', 'import { backend } from \'./backend\'\nexport const { start, body } = backend.ai.stream({ name: \'echo\', meter: false, args: {}, handler: async () => {} })\n')
    expect(await convexConfigFinding(root)).toMatchObject({ status: 'fail', message: expect.stringContaining('persistentTextStreaming is needed by a backend file') })
    expect(await fixConvexConfig(root)).toEqual(['backend/convex.config.ts: mounted persistentTextStreaming'])
    expect(read('convex.config.ts')).toContain('app.use(workpool)\napp.use(persistentTextStreaming)\n')
    expect(await convexConfigFinding(root)).toMatchObject({ status: 'pass' })
  })

  it.each([
    ['taken off the capability', 'const { stream } = backend.ai\nexport const { start, body } = stream({ allow: \'guests\', name: \'echo\' })\n'],
    ['taken off it under another name', 'const { stream: define } = backend.ai\nexport const { start, body } = define({ name: \'echo\' })\n'],
    ['taken off the backend', 'const { ai: { stream: define } } = backend\nexport const { start, body } = define({ name: \'echo\' })\n'],
    ['kept under another name', 'const define = backend.ai.stream\nexport const { start, body } = define({ name: \'echo\' })\n'],
    ['of a capability under another name', 'const tools = backend.ai\nconst { stream } = tools\nexport const { start, body } = stream({ name: \'echo\' })\n'],
  ])('expects the streaming component for an ai.stream %s', (_, code) => {
    write('echo.ts', `import { backend } from './backend'\n${code}`)
    expect(definesStream(root)).toBe(true)
  })

  it.each([
    ['an agent of the AI SDK', 'export const answer = async () => { const { stream } = await agent.stream({ prompt: \'Hi\' }); return stream }\n'],
    ['a stream read from a call', 'const { stream } = ai.read()\nexport const body = stream\n'],
    ['a comment', '// const { stream } = backend.ai\n'],
  ])('expects no streaming component for %s', (_, code) => {
    write('echo.ts', code)
    expect(definesStream(root)).toBe(false)
  })

  it('keeps a BOM and CRLF line ends', async () => {
    write('convex.config.ts', `\uFEFF${withoutMount(CONFIG, 'workpool').replace(/\n/g, '\r\n')}`)
    write('http.ts', HTTP)
    await fixConvexConfig(root)
    const fixed = read('convex.config.ts')
    expect(fixed.startsWith('\uFEFF')).toBe(true)
    expect(fixed.replace(/\r\n/g, '')).not.toContain('\n')
    expect(await missingMountsAfterFix()).toEqual([])
  })

  it('keeps a comment on the line it annotates', async () => {
    write('convex.config.ts', withoutMount(CONFIG, 'workpool')
      .replace('app.use(workflow)', 'app.use(workflow) // counts')
      .replace('import workflow from \'@convex-dev/workflow/convex.config\'', 'import workflow from \'@convex-dev/workflow/convex.config\' // counts'))
    write('http.ts', HTTP)
    await fixConvexConfig(root)
    const fixed = read('convex.config.ts')
    expect(fixed).toContain('app.use(workflow) // counts\napp.use(workpool)\n')
    expect(fixed).toContain('import workflow from \'@convex-dev/workflow/convex.config\' // counts\nimport workpool from \'@convex-dev/workpool/convex.config\'\n')
  })

  it('counts a mount inside a branch as mounted', async () => {
    write('convex.config.ts', withoutMount(CONFIG, 'workpool')
      .replace('app.use(rateLimiter)', 'app.use(rateLimiter)\nif (process.env.MIGRATE) {\n  app.use(workpool)\n}')
      .replace('import rateLimiter', 'import workpool from \'@convex-dev/workpool/convex.config\'\nimport rateLimiter'))
    write('http.ts', HTTP)
    expect(await convexConfigFinding(root)).toMatchObject({ status: 'pass' })
    expect(await fixConvexConfig(root)).toEqual([])
  })

  it('leaves alone a component mounted under the scaffold\'s name from another file, and says why', async () => {
    write('convex.config.ts', withoutMount(CONFIG, 'workpool')
      .replace('import rateLimiter', 'import workpool from \'./workpool.config\'\nimport rateLimiter')
      .replace('app.use(rateLimiter)', 'app.use(rateLimiter)\napp.use(workpool)'))
    write('http.ts', HTTP)
    const before = read('convex.config.ts')
    const reported = await convexConfigFinding(root)
    expect(reported.status).toBe('warn')
    expect(reported.message).toContain('workpool is left alone')
    expect(reported.message).toContain('./workpool.config')
    expect(await fixConvexConfig(root)).toEqual([])
    expect(read('convex.config.ts')).toBe(before)
  })

  it('leaves alone an import that is never mounted, and says why', async () => {
    write('convex.config.ts', CONFIG.replace('app.use(workpool)\n', ''))
    write('http.ts', HTTP)
    expect((await convexConfigFinding(root)).message).toContain('imports it as workpool but no `use(workpool)` was found')
    expect(await fixConvexConfig(root)).toEqual([])
  })

  it('takes a scaffold mount marked as left out on purpose as it is', async () => {
    write('convex.config.ts', `${withoutMount(CONFIG, 'rateLimiter')}// nuxt-backend-unmounted: rateLimiter\n`)
    write('http.ts', HTTP)
    expect(await convexConfigFinding(root)).toMatchObject({ status: 'pass' })
    expect(await fixConvexConfig(root)).toEqual([])
  })

  it('mounts on the defineApp variable, in the file\'s quotes and semicolons', async () => {
    write('convex.config.ts', [
      'import { defineApp } from "convex/server";',
      'import backend from "nuxt-backend/convex.config";',
      '',
      'const project = defineApp();',
      'project.use(backend);',
      '',
      'export default project;',
      '',
    ].join('\n'))
    write('http.ts', HTTP)
    await fixConvexConfig(root)
    const fixed = read('convex.config.ts')
    expect(fixed).toContain('import rateLimiter from "@convex-dev/rate-limiter/convex.config";')
    expect(fixed).toContain('project.use(workpool);\n\nexport default project;')
    expect(await convexConfigFinding(root)).toMatchObject({ status: 'pass' })
  })

  it('picks another name when the scaffold\'s is taken', async () => {
    write('convex.config.ts', `${withoutMount(CONFIG, 'workpool')}\nconst workpool = 1\n`)
    write('http.ts', HTTP)
    await fixConvexConfig(root)
    expect(read('convex.config.ts')).toContain('import workpool2 from \'@convex-dev/workpool/convex.config\'')
    expect(read('convex.config.ts')).toContain('app.use(workpool2)')
  })

  it('reports a file that does not parse, never crashes, and never writes it', async () => {
    const broken = `${withoutMount(CONFIG, 'workpool')}\nconst = ;\n`
    write('convex.config.ts', broken)
    write('http.ts', HTTP)
    const reported = await convexConfigFinding(root)
    expect(reported.status).toBe('warn')
    expect(reported.message).toContain('Could not check the mounts: backend/convex.config.ts')
    expect(await fixConvexConfig(root)).toEqual(['backend/convex.config.ts: left as it is — it does not parse'])
    expect(read('convex.config.ts')).toBe(broken)
    await expect(readBackendHealth(root)).resolves.toMatchObject({ mounts: [] })
  })

  it('names a name the component declares that an env object written out by name lacks, and doctor --fix forwards it in its place', async () => {
    const without = FORWARDING.replace('    MONITORING_DSN: app.env.MONITORING_DSN,\n', '')
    write('convex.config.ts', without)
    write('http.ts', HTTP)
    expect(await readConvexConfigDrift(root)).toMatchObject({ missingForwards: ['MONITORING_DSN'], staleForwards: [] })
    expect(await convexConfigFinding(root)).toMatchObject({ status: 'warn', message: expect.stringContaining('does not forward MONITORING_DSN to the backend component') })
    expect(await fixConvexConfig(root)).toEqual(['backend/convex.config.ts: forwarded MONITORING_DSN'])
    expect(read('convex.config.ts')).toBe(FORWARDING)
    expect(await convexConfigFinding(root)).toMatchObject({ status: 'pass' })
  })

  it('forwards several missing names on the app\'s own name, each after the one before it', async () => {
    const config = FORWARDING.replace(/\bapp\b/g, 'project')
    write('convex.config.ts', config.replace('    EMAIL_FROM: project.env.EMAIL_FROM,\n', '').replace('    BACKEND_ENVIRONMENT: project.env.BACKEND_ENVIRONMENT,\n', ''))
    write('http.ts', HTTP)
    expect(await fixConvexConfig(root)).toEqual(['backend/convex.config.ts: forwarded BACKEND_ENVIRONMENT, EMAIL_FROM'])
    expect(read('convex.config.ts')).toBe(config)
  })

  it('asks nothing of a mount that forwards through forwardEnv', async () => {
    write('convex.config.ts', CONFIG)
    write('http.ts', HTTP)
    expect(await readConvexConfigDrift(root)).toMatchObject({ missingForwards: [], staleForwards: [] })
  })

  it('names a forward 0.2.0 removed, which the push fails on, and doctor --fix deletes the scaffold\'s own line', async () => {
    const stale = '    EMAIL_TEST_MODE: app.env.EMAIL_TEST_MODE,\n'
    write('convex.config.ts', FORWARDING.replace('    EMAIL_API_KEY:', stale + '    EMAIL_API_KEY:'))
    write('http.ts', HTTP)
    expect(await readConvexConfigDrift(root)).toMatchObject({ missingForwards: [], staleForwards: ['EMAIL_TEST_MODE'] })
    const reported = await convexConfigFinding(root)
    expect(reported).toMatchObject({ status: 'fail', fixHint: expect.stringContaining('doctor --fix` to delete the EMAIL_TEST_MODE line') })
    expect(reported.message).toContain('still forwards EMAIL_TEST_MODE, which 0.2.0 removed (BACKEND_ENVIRONMENT replaces them)')
    expect(await fixConvexConfig(root)).toEqual(['backend/convex.config.ts: deleted the forwarded EMAIL_TEST_MODE, which 0.2.0 removed'])
    expect(read('convex.config.ts')).toBe(FORWARDING)
    expect(await convexConfigFinding(root)).toMatchObject({ status: 'pass' })
  })

  it('deletes several stale forwards, on the app\'s own name, with a comment on the line', async () => {
    const lines = '    MONITORING_ENVIRONMENT: project.env.MONITORING_ENVIRONMENT, // old\n    EMAIL_TEST_MODE: project.env.EMAIL_TEST_MODE,\n'
    const config = FORWARDING.replace(/\bapp\b/g, 'project')
    write('convex.config.ts', config.replace('    EMAIL_API_KEY:', lines + '    EMAIL_API_KEY:'))
    write('http.ts', HTTP)
    expect(await fixConvexConfig(root)).toEqual(['backend/convex.config.ts: deleted the forwarded MONITORING_ENVIRONMENT, EMAIL_TEST_MODE, which 0.2.0 removed'])
    expect(read('convex.config.ts')).toBe(config)
  })

  it('leaves a stale forward the app wrote another way to its owner, and says so', async () => {
    const stale = '    EMAIL_TEST_MODE: \'true\',\n'
    write('convex.config.ts', FORWARDING.replace('    EMAIL_API_KEY:', stale + '    EMAIL_API_KEY:'))
    write('http.ts', HTTP)
    expect(await fixConvexConfig(root)).toEqual(['backend/convex.config.ts: left the forwarded EMAIL_TEST_MODE as it is — written another way than NAME: app.env.NAME; delete it by hand'])
    expect(read('convex.config.ts')).toContain(stale)
  })

  it('expects the presence component once a backend file imports setupPresence from nuxt-backend/data, and mounts it', async () => {
    mkdirSync(join(root, 'node_modules/@convex-dev/presence'), { recursive: true })
    writeFileSync(join(root, 'node_modules/@convex-dev/presence/package.json'), '{ "name": "@convex-dev/presence", "version": "0.3.0" }\n')
    write('convex.config.ts', CONFIG)
    write('http.ts', HTTP)
    expect(await convexConfigFinding(root)).toMatchObject({ status: 'pass' })
    write('rooms.ts', 'import { setupPresence } from \'nuxt-backend/data\'\nimport { components } from \'./_generated/api\'\nexport const rooms = setupPresence(components)\n')
    expect(await convexConfigFinding(root)).toMatchObject({ status: 'fail', message: expect.stringContaining('does not mount presence') })
    expect(await fixConvexConfig(root)).toEqual(['backend/convex.config.ts: mounted presence'])
    expect(read('convex.config.ts')).toContain('app.use(presence)')
  })

  it('lists the app\'s own mounts beside the scaffold\'s', async () => {
    write('convex.config.ts', CONFIG.replace('export default app', 'import presence from \'@convex-dev/presence/convex.config\'\napp.use(presence)\n\nexport default app'))
    write('http.ts', HTTP)
    const { mounts } = await readConvexConfigDrift(root)
    expect(mounts.at(-1)).toEqual({ from: '@convex-dev/presence/convex.config', name: 'presence', mounted: true, scaffold: false })
    expect(mounts.find(mount => mount.name === 'workpool')).toMatchObject({ mounted: true, scaffold: true })
  })

  it('reads Crons only from an import, in any file of the functions directory', async () => {
    installCrons()
    write('convex.config.ts', CONFIG)
    write('http.ts', HTTP)
    // A doc comment, a block comment and a string name it without importing it.
    write('notes.ts', '/** Call new Crons(components.crons) to schedule. */\n/* Crons */\nexport const hint = \'Crons\'\n')
    // A URL's // does not hide the code after it.
    write('links.ts', 'export const docs = \'https://nuxt-backend.dev\'; export const n = 1\n')
    expect(await convexConfigFinding(root)).toMatchObject({ status: 'pass' })
    mkdirSync(join(root, 'backend/jobs'))
    write('jobs/digest.ts', DIGEST)
    expect(await convexConfigFinding(root)).toMatchObject({ status: 'fail', message: expect.stringContaining('does not mount crons') })
  })

  it('leaves the crons mount out, and says to install it, while @convex-dev/crons is not installed', async () => {
    write('convex.config.ts', CONFIG)
    write('http.ts', HTTP)
    write('digest.ts', DIGEST)
    const reported = await convexConfigFinding(root)
    expect(reported.status).toBe('fail')
    expect(reported.message).toContain('needs @convex-dev/crons, which is not installed')
    expect(await fixConvexConfig(root)).toEqual([])
    expect(read('convex.config.ts')).toBe(CONFIG)
  })

  it('mounts only on a top-level defineApp variable, and leaves an app built in a function alone', async () => {
    const iife = [
      'import { defineApp } from \'convex/server\'',
      'import backend from \'nuxt-backend/convex.config\'',
      '',
      'export default (() => {',
      '  const app = defineApp()',
      '  app.use(backend)',
      '  return app',
      '})()',
      '',
    ].join('\n')
    write('convex.config.ts', iife)
    write('http.ts', HTTP)
    const reported = await convexConfigFinding(root)
    expect(reported.status).toBe('warn')
    expect(reported.message).toContain('ambiguous')
    expect(await fixConvexConfig(root)).toEqual([])
    expect(read('convex.config.ts')).toBe(iife)
  })

  it('keeps every line end of a file that mixes CRLF and LF', async () => {
    const lines = withoutMount(CONFIG, 'workpool').split('\n')
    const mixed = lines.map((line, index) => index % 3 === 0 ? `${line}\r` : line).join('\n')
    write('convex.config.ts', mixed)
    write('http.ts', HTTP)
    expect(await fixConvexConfig(root)).toEqual(['backend/convex.config.ts: mounted workpool'])
    const fixed = read('convex.config.ts')
    // Removing the two added lines gives back the original, byte for byte.
    const added = ['import workpool from \'@convex-dev/workpool/convex.config\'', 'app.use(workpool)']
    expect(fixed.split('\n').filter(line => !added.includes(line.replace(/\r$/, ''))).join('\n')).toBe(mixed)
  })

  it('writes through a symlink to the real file, and keeps its mode', async () => {
    mkdirSync(join(root, 'shared'))
    writeFileSync(join(root, 'shared/convex.config.ts'), withoutMount(CONFIG, 'workpool'))
    chmodSync(join(root, 'shared/convex.config.ts'), 0o640)
    // What the file system kept of it: Windows keeps only the read-only bit.
    const mode = statSync(join(root, 'shared/convex.config.ts')).mode & 0o777
    symlinkSync(join(root, 'shared/convex.config.ts'), join(root, 'backend/convex.config.ts'))
    write('http.ts', HTTP)
    await fixConvexConfig(root)
    expect(lstatSync(join(root, 'backend/convex.config.ts')).isSymbolicLink()).toBe(true)
    expect(readFileSync(join(root, 'shared/convex.config.ts'), 'utf-8')).toContain('app.use(workpool)')
    expect(statSync(join(root, 'shared/convex.config.ts')).mode & 0o777).toBe(mode)
    expect(readdirSync(join(root, 'shared')).filter(file => file.endsWith('.tmp'))).toEqual([])
  })
})
