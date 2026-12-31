import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { convexConfigFinding, readConvexConfig } from '../../src/convex-config'
import { FORWARDED_ENV } from '../../src/convex/core/forwarded-env'
import { readBackendHealth } from '../../src/devtools/health'
import { MANAGED_FILE_TEMPLATES } from '../../src/templates'

// The convex-config check, over an app's files: what the backend runs on, and
// whether `convex.config.ts` mounts it, in the shapes a real file takes.

const MANAGED = MANAGED_FILE_TEMPLATES['convex.config.ts']
const MOUNT = 'app.use(backend, { env: forwardEnv(app.env) })'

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

/** The managed file with components of the app's own beside the package's. */
function mounting(...components: string[]) {
  const imports = components.map(name => `import ${name} from '@convex-dev/${name}/convex.config'\n`).join('')
  return `${imports}${MANAGED.replace(MOUNT, [MOUNT, ...components.map(name => `app.use(${name})`)].join('\n'))}`
}

describe('the package\'s own component', () => {
  it('passes for the managed file', async () => {
    write('convex.config.ts', MANAGED)
    expect(await readConvexConfig(root)).toEqual({
      file: 'backend/convex.config.ts',
      mounts: [{ from: 'nuxt-backend/convex.config', name: 'backend', mounted: true }],
      missing: [],
      missingForwards: [],
    })
    expect(await convexConfigFinding(root)).toMatchObject({ status: 'pass' })
  })

  it('fails when the file does not mount it, with the lines to add', async () => {
    write('convex.config.ts', 'import { defineApp } from \'convex/server\'\nexport default defineApp()\n')
    const found = await convexConfigFinding(root)
    expect(found).toMatchObject({ status: 'fail', message: expect.stringContaining('does not mount backend') })
    expect(found.fixHint).toContain('import backend from \'nuxt-backend/convex.config\'')
    expect(found.fixHint).toContain(MOUNT)
  })

  it('knows it by its import, whatever the file calls it and wherever it mounts it', async () => {
    write('convex.config.ts', [
      'import { defineApp } from "convex/server";',
      'import saas from "nuxt-backend/convex.config.js";',
      'function build() {',
      '  const root = defineApp();',
      '  if (root) root.use(saas);',
      '  return root;',
      '}',
      'export default build();',
    ].join('\r\n'))
    expect((await readConvexConfig(root)).mounts).toEqual([{ from: 'nuxt-backend/convex.config', name: 'saas', mounted: true }])
    expect(await convexConfigFinding(root)).toMatchObject({ status: 'pass' })
  })

  it('warns about a file that is not there, and one it cannot parse', async () => {
    expect(await convexConfigFinding(root)).toMatchObject({ status: 'warn', fixHint: expect.stringContaining('doctor --fix') })
    write('convex.config.ts', 'const app = defineApp({\n')
    expect(await convexConfigFinding(root)).toMatchObject({ status: 'warn', message: expect.stringContaining('Could not check the mounts') })
  })
})

describe('the env the component reads', () => {
  const byName = (names: readonly string[]) => MANAGED.replace('forwardEnv(app.env)', `{ ${names.map(name => `${name}: app.env.${name}`).join(', ')} }`)

  it('names what an env object written out by name leaves out', async () => {
    write('convex.config.ts', byName(FORWARDED_ENV))
    expect(await convexConfigFinding(root)).toMatchObject({ status: 'pass' })
    write('convex.config.ts', byName(FORWARDED_ENV.filter(name => name !== 'MONITORING_DSN')))
    const found = await convexConfigFinding(root)
    expect(found).toMatchObject({ status: 'warn', message: expect.stringContaining('does not forward MONITORING_DSN') })
    expect(found.fixHint).toContain('forwardEnv(app.env)')
  })
})

describe('the components optional features run on', () => {
  const CHAT = 'import { backend } from \'./backend\'\nexport const { send } = backend.ai.chat({ name: \'Helper\' })\n'
  const KNOWLEDGE = 'import { backend } from \'./backend\'\nexport const library = backend.ai.knowledge({ name: \'library\' })\n'
  const PRESENCE = 'import { defineBackend } from \'nuxt-backend/server\'\nimport { config } from \'./config.generated\'\nexport * from \'nuxt-backend/api\'\nexport const backend = defineBackend({ ...config, presence: {} })\n'

  it('asks for each one once a backend file turns its feature on', async () => {
    write('convex.config.ts', MANAGED)
    write('chat.ts', CHAT)
    write('knowledge.ts', KNOWLEDGE)
    write('backend.ts', PRESENCE)
    expect((await readConvexConfig(root)).missing.map(mount => mount.name)).toEqual(['agent', 'rag', 'presence'])
    const found = await convexConfigFinding(root)
    expect(found).toMatchObject({ status: 'fail', message: expect.stringContaining('agent, which ai.chat runs on') })
    expect(found.fixHint).toContain('pnpm add @convex-dev/rag')
    expect(found.fixHint).toContain('app.use(presence)')

    write('convex.config.ts', mounting('agent', 'rag', 'presence'))
    expect(await convexConfigFinding(root)).toMatchObject({ status: 'pass' })
  })

  it('lists what the app mounts beside them, for the DevTools panel', async () => {
    write('convex.config.ts', mounting('aggregate'))
    write('chat.ts', CHAT)
    expect((await readBackendHealth(root)).mounts).toEqual([
      { from: 'nuxt-backend/convex.config', name: 'backend', mounted: true },
      { from: '@convex-dev/agent/convex.config', name: 'agent', mounted: false },
      { from: '@convex-dev/aggregate/convex.config', name: 'aggregate', mounted: true },
    ])
  })
})
