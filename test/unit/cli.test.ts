import { cpSync, mkdirSync, mkdtempSync, existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runCommand } from 'citty'
import { parse } from 'yaml'
import { agentsSection, installedVersion, mergeAgentsMd, PROJECT_SKILLS } from '../../src/agents'
import { AGENT_SKILLS } from '../../src/guidance/skills'
import { main } from '../../src/cli/main'
import { scaffoldBackendFiles } from '../../src/scaffold'
import { BACKEND_FILE_TEMPLATES, DEFAULT_INDEX_PAGE_TEMPLATE, DEFAULT_LAYOUT_TEMPLATE, MANAGED_FILE_TEMPLATES } from '../../src/templates'

// A provider that refuses every call: no test here reaches a live one.
vi.mock('../../src/cli/billing/provider', async (importOriginal) => {
  const refuse = () => Promise.reject(new Error('401 Unauthorized'))
  return { ...await importOriginal<typeof import('../../src/cli/billing/provider')>(), polarProvider: () => ({ account: { read: refuse }, organization: { read: refuse }, meters: { list: refuse }, webhooks: { find: refuse }, customers: { known: refuse } }) }
})

let rootDir: string

beforeEach(() => {
  // A deploy key exported in the shell running the suite would have `doctor`
  // refuse or check that deployment. These tests assume none is selected.
  vi.stubEnv('CONVEX_DEPLOY_KEY', undefined)
  vi.stubEnv('CONVEX_DEPLOYMENT_TOKEN', undefined)
  // The pnpm a pnpm project installs with decides whether init writes a
  // `permissions` entry. pnpm 11 reads none, whatever pnpm runs the suite.
  vi.stubEnv('npm_config_user_agent', 'pnpm/11.26.0 npm/? node/v24.11.0 darwin arm64')
  rootDir = mkdtempSync(join(tmpdir(), 'nuxt-backend-cli-'))
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  rmSync(rootDir, { recursive: true, force: true })
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  process.exitCode = undefined
})

async function run(args: string[]) {
  await runCommand(main, { rawArgs: [...args, '--cwd', rootDir] })
}

describe('scaffoldBackendFiles options', () => {
  it('writes backend.ts, the generated config, the lock and the three managed files, and points Convex at backend/', () => {
    const written = scaffoldBackendFiles(rootDir, { log: () => {} })
    expect(written.sort()).toEqual([...Object.keys(BACKEND_FILE_TEMPLATES).map(file => `backend/${file}`), 'convex.json'].sort())
    expect(readdirSync(join(rootDir, 'backend')).sort()).toEqual(Object.keys(BACKEND_FILE_TEMPLATES).sort())
    for (const [file, content] of Object.entries(BACKEND_FILE_TEMPLATES)) expect(readFileSync(join(rootDir, 'backend', file), 'utf-8'), file).toBe(content)
    expect(JSON.parse(readFileSync(join(rootDir, 'convex.json'), 'utf-8'))).toEqual({ functions: 'backend/' })
    // A second run finds every file, and writes none.
    expect(scaffoldBackendFiles(rootDir, { log: () => {} })).toEqual([])
  })

  it('never overwrites without force', () => {
    scaffoldBackendFiles(rootDir, { log: () => {} })
    const target = join(rootDir, 'backend/backend.ts')
    writeFileSync(target, '// customized')

    scaffoldBackendFiles(rootDir, { log: () => {} })
    expect(readFileSync(target, 'utf-8')).toBe('// customized')

    scaffoldBackendFiles(rootDir, { force: true, log: () => {} })
    expect(readFileSync(target, 'utf-8')).toBe(BACKEND_FILE_TEMPLATES['backend.ts'])
  })

  it('keeps a managed file the app made its own, forced too, and says so; force takes an edited one back', () => {
    scaffoldBackendFiles(rootDir, { log: () => {} })
    const target = join(rootDir, 'backend/http.ts')
    writeFileSync(target, 'export { default } from \'./router\'\n')

    expect(scaffoldBackendFiles(rootDir, { log: () => {} })).toEqual([])
    expect(readFileSync(target, 'utf-8')).toBe('export { default } from \'./router\'\n')

    const lines: string[] = []
    expect(scaffoldBackendFiles(rootDir, { force: true, log: line => lines.push(line) })).not.toContain('backend/http.ts')
    expect(readFileSync(target, 'utf-8')).toBe('export { default } from \'./router\'\n')
    expect(lines.join('\n')).toContain('Kept backend/http.ts')

    // Edited under the marker: force takes the package's text back.
    const edited = `${MANAGED_FILE_TEMPLATES['auth.config.ts']}// mine\nexport const extra = 1\n`
    writeFileSync(join(rootDir, 'backend/auth.config.ts'), edited)
    expect(scaffoldBackendFiles(rootDir, { log: () => {} })).toEqual([])
    expect(readFileSync(join(rootDir, 'backend/auth.config.ts'), 'utf-8')).toBe(edited)
    expect(scaffoldBackendFiles(rootDir, { force: true, log: () => {} })).toContain('backend/auth.config.ts')
    expect(readFileSync(join(rootDir, 'backend/auth.config.ts'), 'utf-8')).toBe(MANAGED_FILE_TEMPLATES['auth.config.ts'])
  })

  it('leaves an app on the 0.6 layout as it is, unless it is moving it', () => {
    const auth = 'import { setupAuth } from \'nuxt-backend/auth\'\n'
    mkdirSync(join(rootDir, 'backend'))
    writeFileSync(join(rootDir, 'backend/auth.ts'), auth)

    expect(scaffoldBackendFiles(rootDir, { log: () => {} })).toEqual([])
    expect(readdirSync(join(rootDir, 'backend'))).toEqual(['auth.ts'])

    expect(scaffoldBackendFiles(rootDir, { move: true, log: () => {} })).toContain('backend/backend.ts')
    expect(readFileSync(join(rootDir, 'backend/auth.ts'), 'utf-8')).toBe(auth)
  })

  it('takes a file only 0.6 generated for the 0.6 layout, with no import to read', () => {
    mkdirSync(join(rootDir, 'backend'))
    writeFileSync(join(rootDir, 'backend/paths.generated.ts'), 'export const paths = {}\n')
    expect(scaffoldBackendFiles(rootDir, { log: () => {} })).toEqual([])
  })

  it('scaffolds a Convex app whose own files carry 0.6\'s names but import nothing of the package', () => {
    mkdirSync(join(rootDir, 'backend'))
    writeFileSync(join(rootDir, 'backend/functions.ts'), 'import { query } from \'./_generated/server\'\nexport const ping = query({ handler: async () => \'pong\' })\n')
    writeFileSync(join(rootDir, 'backend/auth.ts'), 'export const owner = \'me\'\n')
    expect(scaffoldBackendFiles(rootDir, { log: () => {} })).toContain('backend/backend.ts')
  })

  it('writes nothing into a Convex Auth backend, its auth.ts included, even when moving', () => {
    cpSync(join(__dirname, '../../test/fixtures/convex-auth/backend'), join(rootDir, 'backend'), { recursive: true })
    const before = readdirSync(join(rootDir, 'backend')).sort()
    expect(scaffoldBackendFiles(rootDir, { log: () => {} })).toEqual([])
    expect(scaffoldBackendFiles(rootDir, { move: true, log: () => {} })).toEqual([])
    expect(readdirSync(join(rootDir, 'backend')).sort()).toEqual(before)
  })

  it('init in a Convex Auth app writes none of the backend files, and says why', async () => {
    cpSync(join(__dirname, '../../test/fixtures/convex-auth/backend'), join(rootDir, 'backend'), { recursive: true })
    await run(['init'])
    expect(existsSync(join(rootDir, 'backend/backend.ts'))).toBe(false)
    expect(existsSync(join(rootDir, 'backend/http.ts'))).toBe(false)
    expect(vi.mocked(console.log).mock.calls.flat().join('\n')).toContain('This app runs Convex Auth')
  })
})

describe('init — agent files', () => {
  it('writes AGENTS.md and .mcp.json, and says so', async () => {
    await run(['init'])

    expect(readFileSync(join(rootDir, 'AGENTS.md'), 'utf-8')).toContain('<!-- nuxt-backend-start -->')
    expect(JSON.parse(readFileSync(join(rootDir, '.mcp.json'), 'utf-8'))).toEqual({ mcpServers: { 'nuxt-backend': { command: 'npx', args: ['nuxt-backend', 'mcp'] } } })
    const logs = vi.mocked(console.log).mock.calls.flat().join('\n')
    expect(logs).toContain('Created AGENTS.md')
    expect(logs).toContain('Created .mcp.json with the developer MCP server (npx nuxt-backend mcp)')
  })

  it('keeps an existing AGENTS.md and .mcp.json, and is quiet the second time', async () => {
    writeFileSync(join(rootDir, 'AGENTS.md'), '# House rules\n')
    writeFileSync(join(rootDir, '.mcp.json'), '{\n    "mcpServers": {\n        "docs": { "url": "https://example.com/mcp" }\n    }\n}\n')

    await run(['init'])
    const agents = readFileSync(join(rootDir, 'AGENTS.md'), 'utf-8')
    expect(agents.startsWith('# House rules\n\n<!-- nuxt-backend-start -->')).toBe(true)
    const mcp = readFileSync(join(rootDir, '.mcp.json'), 'utf-8')
    expect(Object.keys((JSON.parse(mcp) as { mcpServers: object }).mcpServers)).toEqual(['docs', 'nuxt-backend'])
    expect(mcp).toMatch(/^\{\n {4}"mcpServers"/)

    vi.mocked(console.log).mockClear()
    await run(['init'])
    expect(readFileSync(join(rootDir, 'AGENTS.md'), 'utf-8')).toBe(agents)
    expect(readFileSync(join(rootDir, '.mcp.json'), 'utf-8')).toBe(mcp)
    expect(vi.mocked(console.log).mock.calls.flat().join('\n')).not.toMatch(/AGENTS\.md|\.mcp\.json/)
  })

  it('refreshes only the agent files with --agents, keeping the text around the section', async () => {
    const stale = mergeAgentsMd('# House rules\n', { version: '0.0.1' }).content
    writeFileSync(join(rootDir, 'AGENTS.md'), `${stale}\n## After\n`)

    await run(['init', '--agents'])

    expect(readFileSync(join(rootDir, 'AGENTS.md'), 'utf-8')).toBe(`# House rules\n\n${agentsSection(installedVersion(rootDir))}\n## After\n`)
    expect(JSON.parse(readFileSync(join(rootDir, '.mcp.json'), 'utf-8'))).toEqual({ mcpServers: { 'nuxt-backend': { command: 'npx', args: ['nuxt-backend', 'mcp'] } } })
    expect(existsSync(join(rootDir, 'backend'))).toBe(false)
    expect(existsSync(join(rootDir, '.env.example'))).toBe(false)
    expect(vi.mocked(console.log).mock.calls.flat().join('\n')).toContain('Replaced the nuxt-backend section in AGENTS.md')
  })

  it('refuses an AGENTS.md whose markers do not pair up, and leaves it as it is', async () => {
    const notes = '# Notes\n<!-- nuxt-backend-start -->\nmy own notes\n'
    writeFileSync(join(rootDir, 'AGENTS.md'), notes)

    await run(['init', '--agents'])

    expect(readFileSync(join(rootDir, 'AGENTS.md'), 'utf-8')).toBe(notes)
    expect(process.exitCode).toBe(1)
    expect(vi.mocked(console.log).mock.calls.flat().join('\n')).toContain('unpaired or repeated nuxt-backend markers')
  })

  it('installs every agent skill the package ships, and reports it in --json', async () => {
    const progress = vi.spyOn(console, 'error').mockImplementation(() => {})
    await run(['init', '--json'])

    expect(readdirSync(join(rootDir, PROJECT_SKILLS)).sort()).toEqual(AGENT_SKILLS.map(skill => skill.name).sort())
    expect(progress.mock.calls.flat().join('\n')).toContain(`Installed the nuxt-backend agent skills in ${PROJECT_SKILLS}`)
    const report = JSON.parse(vi.mocked(console.log).mock.calls.at(-1)![0] as string) as { data: { skills: unknown } }
    expect(report.data.skills).toEqual({ installed: AGENT_SKILLS.map(skill => skill.name).sort(), refreshed: [], removed: [], stale: [] })
  })

  it('refreshes a skill another version wrote with --agents, and only reports it without', async () => {
    await run(['init'])
    const skill = join(rootDir, PROJECT_SKILLS, 'nuxt-backend-billing/SKILL.md')
    const current = readFileSync(skill, 'utf-8')
    writeFileSync(skill, 'old guidance')

    vi.mocked(console.log).mockClear()
    await run(['init'])
    expect(readFileSync(skill, 'utf-8')).toBe('old guidance')
    expect(vi.mocked(console.log).mock.calls.flat().join('\n')).toContain('init --agents` refreshes them')

    vi.spyOn(console, 'error').mockImplementation(() => {})
    await run(['init', '--agents', '--json'])
    expect(readFileSync(skill, 'utf-8')).toBe(current)
    expect(JSON.parse(vi.mocked(console.log).mock.calls.at(-1)![0] as string).data).toEqual({ agentsMd: 'unchanged', mcpJson: 'unchanged', skills: { installed: [], refreshed: ['nuxt-backend-billing'], removed: [], stale: [] }, mcpSdkDependency: null, pnpmWorkspace: null })
  })

  it('refreshes a skill another version wrote with --force too, beside the scaffold', async () => {
    await run(['init'])
    const skill = join(rootDir, PROJECT_SKILLS, 'nuxt-backend-billing/SKILL.md')
    const current = readFileSync(skill, 'utf-8')
    writeFileSync(skill, 'old guidance')

    vi.mocked(console.log).mockClear()
    await run(['init', '--force'])
    expect(readFileSync(skill, 'utf-8')).toBe(current)
    expect(vi.mocked(console.log).mock.calls.flat().join('\n')).toContain('Refreshed the nuxt-backend agent skills nuxt-backend-billing')
  })

  it('writes none of them with --no-agents', async () => {
    await run(['init', '--no-agents'])

    expect(existsSync(join(rootDir, 'AGENTS.md'))).toBe(false)
    expect(existsSync(join(rootDir, '.mcp.json'))).toBe(false)
    expect(existsSync(join(rootDir, PROJECT_SKILLS))).toBe(false)
    expect(existsSync(join(rootDir, 'backend/backend.ts'))).toBe(true)
  })

  describe('under pnpm', () => {
    const workspace = () => join(rootDir, 'pnpm-workspace.yaml')
    const pnpm = (version: string) => vi.stubEnv('npm_config_user_agent', `pnpm/${version} npm/? node/v24.11.0 darwin arm64`)

    beforeEach(() => writeFileSync(join(rootDir, 'pnpm-lock.yaml'), 'lockfileVersion: \'9.0\'\n'))

    it('denies pnpm 12\'s second link of the agent skills it installed, in a new pnpm-workspace.yaml', async () => {
      pnpm('12.16.1')
      const progress = vi.spyOn(console, 'error').mockImplementation(() => {})
      await run(['init', '--json'])

      expect(parse(readFileSync(workspace(), 'utf-8'))).toEqual({ permissions: { 'nuxt-backend': { skills: false } } })
      expect(progress.mock.calls.flat().join('\n')).toContain('Created pnpm-workspace.yaml with skills: false for nuxt-backend under permissions')
      expect(JSON.parse(vi.mocked(console.log).mock.calls.at(-1)![0] as string).data).toMatchObject({ pnpmWorkspace: 'created' })

      // A second run finds the entry, and changes nothing.
      const written = readFileSync(workspace(), 'utf-8')
      await run(['init', '--agents', '--json'])
      expect(readFileSync(workspace(), 'utf-8')).toBe(written)
      expect(JSON.parse(vi.mocked(console.log).mock.calls.at(-1)![0] as string).data).toMatchObject({ pnpmWorkspace: 'unchanged' })
    })

    it('adds the entry to the file the project has, keeping every key and comment', async () => {
      pnpm('12.16.1')
      const settings = '# Hoist the Convex components for the bundler.\npublicHoistPattern:\n  - \'@convex-dev/*\'\n\nallowBuilds:\n  esbuild: false # works without its script\n'
      writeFileSync(workspace(), settings)
      await run(['init'])

      const written = readFileSync(workspace(), 'utf-8')
      expect(written.startsWith(settings)).toBe(true)
      expect(parse(written)).toEqual({ publicHoistPattern: ['@convex-dev/*'], allowBuilds: { esbuild: false }, permissions: { 'nuxt-backend': { skills: false } } })
      expect(vi.mocked(console.log).mock.calls.flat().join('\n')).toContain('Added skills: false for nuxt-backend under permissions in pnpm-workspace.yaml')
    })

    it('writes nothing for pnpm 11, which warns about a permissions key it does not read, or with --no-agents', async () => {
      pnpm('11.26.0')
      await run(['init'])
      expect(existsSync(workspace())).toBe(false)

      rmSync(join(rootDir, PROJECT_SKILLS), { recursive: true })
      pnpm('12.16.1')
      await run(['init', '--no-agents'])
      expect(existsSync(workspace())).toBe(false)
    })
  })

  it('points a CLAUDE.md that ignores AGENTS.md at it, without editing it', async () => {
    writeFileSync(join(rootDir, 'CLAUDE.md'), '# Claude\n')

    await run(['init'])

    expect(readFileSync(join(rootDir, 'CLAUDE.md'), 'utf-8')).toBe('# Claude\n')
    expect(vi.mocked(console.log).mock.calls.flat().join('\n')).toContain('Add a line with `@AGENTS.md`')
  })
})

describe('init', () => {
  it('scaffolds everything, writes .env.example, and wires nuxt.config', async () => {
    writeFileSync(join(rootDir, 'nuxt.config.ts'), 'export default defineNuxtConfig({})\n')

    await run(['init'])

    expect(existsSync(join(rootDir, 'backend/convex.config.ts'))).toBe(true)
    expect(existsSync(join(rootDir, 'backend/backend.ts'))).toBe(true)
    expect(existsSync(join(rootDir, 'backend/api.lock.json'))).toBe(true)
    expect(readFileSync(join(rootDir, '.env.example'), 'utf-8')).toContain('nuxt-backend env push')
    expect(readFileSync(join(rootDir, 'nuxt.config.ts'), 'utf-8')).toContain('nuxt-backend')
  })

  it.each([
    ['by name', 'export default defineNuxtConfig({\n  // Mine.\n  modules: ["nuxt-backend"]\n})'],
    ['with its options', 'export default defineNuxtConfig({ modules: [[\'nuxt-backend\', { pages: false }]] })\n'],
  ])('leaves a nuxt.config that lists the module %s as it is, and does not say it added it', async (_form, config) => {
    const path = join(rootDir, 'nuxt.config.ts')
    writeFileSync(path, config)
    const log = vi.mocked(console.log)
    await runCommand(main, { rawArgs: ['init', '--cwd', rootDir] })
    expect(readFileSync(path, 'utf8')).toBe(config)
    expect(log.mock.calls.flat().join('\n')).not.toContain('nuxt.config modules')
    expect(log.mock.calls.flat().join('\n')).not.toContain('Add the module yourself')
  })

  it('puts the router outlet into the nuxi starter app.vue, and leaves a touched one alone', async () => {
    const starter = '<template>\n  <div>\n    <NuxtRouteAnnouncer />\n    <NuxtWelcome />\n  </div>\n</template>\n'
    mkdirSync(join(rootDir, 'app'))
    writeFileSync(join(rootDir, 'app/app.vue'), starter)

    await run(['init'])

    expect(readFileSync(join(rootDir, 'app/app.vue'), 'utf-8')).toBe(starter.replace('<NuxtWelcome />', '<NuxtLayout>\n      <NuxtPage />\n    </NuxtLayout>'))
    expect(vi.mocked(console.log).mock.calls.flat().join('\n')).toContain('Replaced <NuxtWelcome /> with <NuxtLayout><NuxtPage /></NuxtLayout> in app/app.vue')
    // The frame comes with it: the app shell as the default layout.
    expect(readFileSync(join(rootDir, 'app/layouts/default.vue'), 'utf-8')).toBe(DEFAULT_LAYOUT_TEMPLATE)
    expect(vi.mocked(console.log).mock.calls.flat().join('\n')).toContain('Created app/layouts/default.vue')

    const custom = '<template>\n  <NuxtLayout>\n    <NuxtPage />\n  </NuxtLayout>\n</template>\n'
    writeFileSync(join(rootDir, 'app/app.vue'), custom)
    await run(['init'])
    expect(readFileSync(join(rootDir, 'app/app.vue'), 'utf-8')).toBe(custom)
  })

  it('restores the default layout if it goes missing, and never touches a layout the app has', async () => {
    mkdirSync(join(rootDir, 'app'))
    writeFileSync(join(rootDir, 'app/app.vue'), '<template>\n  <div>\n    <NuxtRouteAnnouncer />\n    <NuxtWelcome />\n  </div>\n</template>\n')
    await run(['init'])
    const layout = join(rootDir, 'app/layouts/default.vue')
    expect(readFileSync(layout, 'utf-8')).toBe(DEFAULT_LAYOUT_TEMPLATE)

    // Deleted, it comes back: the root still renders the layout and the app has no other.
    rmSync(layout)
    await run(['init'])
    expect(readFileSync(layout, 'utf-8')).toBe(DEFAULT_LAYOUT_TEMPLATE)

    // Edited, it stays as it is.
    writeFileSync(layout, '<template><div><slot /></div></template>\n')
    await run(['init'])
    expect(readFileSync(layout, 'utf-8')).toBe('<template><div><slot /></div></template>\n')

    // An app with a layout of its own under another name gets no second one.
    rmSync(layout)
    writeFileSync(join(rootDir, 'app/layouts/marketing.vue'), '<template><slot /></template>\n')
    await run(['init'])
    expect(existsSync(layout)).toBe(false)
  })

  it('writes no layout over the one a layer brings, and writes it to the folder dir.layouts names', async () => {
    const write = (path: string, contents: string) => {
      mkdirSync(join(rootDir, path, '..'), { recursive: true })
      writeFileSync(join(rootDir, path), contents)
    }
    write('app/app.vue', '<template>\n  <NuxtLayout>\n    <NuxtPage />\n  </NuxtLayout>\n</template>\n')
    const layout = join(rootDir, 'app/layouts/default.vue')

    // Of a layer named in nuxt.config, which cannot be looked into from here.
    write('nuxt.config.ts', 'export default defineNuxtConfig({ extends: [\'@acme/base\'] })\n')
    await run(['init'])
    expect(existsSync(layout)).toBe(false)

    // Of a layer in layers/, which Nuxt registers on its own.
    write('nuxt.config.ts', 'export default defineNuxtConfig({})\n')
    for (const path of ['layers/base/app/layouts/default.vue', 'layers/base/layouts/default/index.vue']) {
      write(path, '<template><slot /></template>\n')
      await run(['init'])
      expect(existsSync(layout), path).toBe(false)
      rmSync(join(rootDir, 'layers'), { recursive: true })
    }

    write('nuxt.config.ts', 'export default defineNuxtConfig({ dir: { layouts: \'frames\' } })\n')
    await run(['init'])
    expect(existsSync(layout)).toBe(false)
    expect(readFileSync(join(rootDir, 'app/frames/default.vue'), 'utf-8')).toBe(DEFAULT_LAYOUT_TEMPLATE)
  })

  it('writes no layout beside a root component that renders no layout', async () => {
    mkdirSync(join(rootDir, 'app'))
    writeFileSync(join(rootDir, 'app/app.vue'), '<template>\n  <NuxtPage />\n</template>\n')
    await run(['init'])
    expect(existsSync(join(rootDir, 'app/layouts'))).toBe(false)
  })

  describe('the home page', () => {
    const starter = '<template>\n  <div>\n    <NuxtRouteAnnouncer />\n    <NuxtWelcome />\n  </div>\n</template>\n'
    const home = () => join(rootDir, 'app/pages/index.vue')
    const page = (path: string, contents = '<template><div /></template>\n') => {
      mkdirSync(join(rootDir, path, '..'), { recursive: true })
      writeFileSync(join(rootDir, path), contents)
    }

    beforeEach(() => page('app/app.vue', starter))

    it('writes one when nothing answers /, as the minimal template has it, and says so', async () => {
      const progress = vi.spyOn(console, 'error').mockImplementation(() => {})
      await run(['init', '--json'])

      expect(readFileSync(home(), 'utf-8')).toBe(DEFAULT_INDEX_PAGE_TEMPLATE)
      expect(progress.mock.calls.flat().join('\n')).toContain('Created app/pages/index.vue: the home page')
      const report = JSON.parse(vi.mocked(console.log).mock.calls.at(-1)![0] as string) as { data: { created: string[] } }
      expect(report.data.created).toContain('app/pages/index.vue')
    })

    it('never writes over the one the app has, or beside a page that answers / already', async () => {
      page('app/pages/index.vue', '<template><h1>Mine</h1></template>\n')
      await run(['init', '--force'])
      expect(readFileSync(home(), 'utf-8')).toBe('<template><h1>Mine</h1></template>\n')
      rmSync(join(rootDir, 'app/pages'), { recursive: true })

      // Pages the router matches / with, in a route group, an index folder, a catch-all and an optional parameter.
      // A client-only page, and the pages of a local layer, laid out for Nuxt 4 or Nuxt 3, count too.
      for (const path of ['app/pages/(marketing)/index.vue', 'app/pages/index/index.tsx', 'app/pages/[...slug].vue', 'app/pages/[[locale]]/index.vue', 'app/pages/index.client.vue', 'layers/site/app/pages/index.vue', 'layers/blog/pages/index.vue']) {
        page(path)
        await run(['init'])
        expect(existsSync(home()), path).toBe(false)
        rmSync(join(rootDir, path.split('/').slice(0, path.startsWith('layers/') ? 1 : 2).join('/')), { recursive: true })
      }
    })

    it('counts a page that definePageMeta moves to /, in any folder', async () => {
      const moved = '<template>\n  <p>Don\'t move</p>\n</template>\n\n<script setup lang="ts">\n// definePageMeta({ path: \'/elsewhere\' })\ndefinePageMeta({ layout: false, path: \'/\' })\n</script>\n'
      for (const path of ['app/pages/welcome.vue', 'app/pages/marketing/home.vue']) {
        page(path, moved)
        await run(['init'])
        expect(existsSync(home()), path).toBe(false)
        rmSync(join(rootDir, 'app/pages'), { recursive: true })
      }
      // An upper-case script tag is read too; a call quoted in a string is not one.
      page('app/pages/welcome.vue', moved.replace('<script setup lang="ts">', '<SCRIPT setup lang="ts">').replace('</script>', '</SCRIPT>'))
      await run(['init'])
      expect(existsSync(home())).toBe(false)
      rmSync(join(rootDir, 'app/pages'), { recursive: true })
      page('app/pages/docs.vue', '<script setup lang="ts">\nconst example = "definePageMeta({ path: \'/\' })"\n</script>\n')
      page('app/pages/about.vue', moved.replace('path: \'/\'', 'path: \'/about-us\''))
      await run(['init'])
      expect(readFileSync(home(), 'utf-8')).toBe(DEFAULT_INDEX_PAGE_TEMPLATE)
    })

    it('writes one beside pages that answer other paths only', async () => {
      page('app/pages/about.vue')
      page('app/pages/[[locale]]/about.vue')
      await run(['init'])
      expect(readFileSync(home(), 'utf-8')).toBe(DEFAULT_INDEX_PAGE_TEMPLATE)
    })

    it('reads the pages folder nuxt.config moves the pages to, and that one alone', async () => {
      writeFileSync(join(rootDir, 'nuxt.config.ts'), 'export default defineNuxtConfig({\n  dir: { pages: \'routes\' },\n})\n')
      page('app/routes/index.vue')
      await run(['init'])
      expect(existsSync(home())).toBe(false)

      // The default folder, which Nuxt no longer reads, counts for nothing.
      rmSync(join(rootDir, 'app/routes/index.vue'))
      page('app/pages/index.vue', '<template><h1>Old</h1></template>\n')
      await run(['init'])
      expect(readFileSync(join(rootDir, 'app/routes/index.vue'), 'utf-8')).toBe(DEFAULT_INDEX_PAGE_TEMPLATE)
      expect(readFileSync(home(), 'utf-8')).toBe('<template><h1>Old</h1></template>\n')
    })

    it('takes an absolute dir.pages as it is', async () => {
      const routes = join(rootDir, 'routes').replace(/\\/g, '/')
      writeFileSync(join(rootDir, 'nuxt.config.ts'), `export default defineNuxtConfig({\n  dir: { pages: '${routes}' },\n})\n`)
      await run(['init'])
      expect(readFileSync(join(rootDir, 'routes/index.vue'), 'utf-8')).toBe(DEFAULT_INDEX_PAGE_TEMPLATE)
      expect(existsSync(home())).toBe(false)
    })

    it('reads nuxt.config as Nuxt does: no comment, nested key, or root pages/ beside app/ moves the pages', async () => {
      page('pages/index.vue')
      writeFileSync(join(rootDir, 'nuxt.config.ts'), [
        'export default defineNuxtConfig({',
        '  // dir: { pages: \'routes\' },',
        '  /* srcDir: \'src\', */',
        '  typescript: { tsConfig: { extends: \'../tsconfig.json\' } },',
        '  app: { head: { title: \'https://example.com // not a comment\' } },',
        '})',
        '',
      ].join('\n'))
      await run(['init'])
      expect(readFileSync(home(), 'utf-8')).toBe(DEFAULT_INDEX_PAGE_TEMPLATE)
    })

    it('finds the root component and the pages in the source folder: the srcDir nuxt.config sets, or the root of an app laid out for Nuxt 3', async () => {
      rmSync(join(rootDir, 'app'), { recursive: true })
      page('src/app.vue', starter)
      writeFileSync(join(rootDir, 'nuxt.config.ts'), 'export default defineNuxtConfig({\n  srcDir: \'src\',\n})\n')
      await run(['init'])
      expect(readFileSync(join(rootDir, 'src/app.vue'), 'utf-8')).toContain('<NuxtPage />')
      expect(readFileSync(join(rootDir, 'src/pages/index.vue'), 'utf-8')).toBe(DEFAULT_INDEX_PAGE_TEMPLATE)

      rmSync(join(rootDir, 'src'), { recursive: true })
      rmSync(join(rootDir, 'nuxt.config.ts'))
      page('app.vue', starter)
      await run(['init'])
      expect(readFileSync(join(rootDir, 'pages/index.vue'), 'utf-8')).toBe(DEFAULT_INDEX_PAGE_TEMPLATE)
      expect(existsSync(join(rootDir, 'app'))).toBe(false)
    })

    it('writes none in an app that extends a layer, or whose root component renders no pages', async () => {
      writeFileSync(join(rootDir, 'nuxt.config.ts'), 'export default defineNuxtConfig({\n  extends: [\'docus\'],\n})\n')
      await run(['init'])
      expect(existsSync(home())).toBe(false)

      // A config it cannot read whole may extend a layer as well: a spread, or no object literal.
      for (const config of ['const base = { extends: [\'./theme\'] }\nexport default defineNuxtConfig({\n  ...base,\n})\n', 'import config from \'./config\'\nexport default defineNuxtConfig(config)\n']) {
        writeFileSync(join(rootDir, 'nuxt.config.ts'), config)
        await run(['init'])
        expect(existsSync(home()), config).toBe(false)
      }

      rmSync(join(rootDir, 'nuxt.config.ts'))
      page('app/app.vue', '<template>\n  <div>Hello</div>\n</template>\n')
      await run(['init'])
      expect(existsSync(home())).toBe(false)
    })
  })

  it('keeps the CRLF line ends of a manifest checked out on Windows', async () => {
    const manifestPath = join(rootDir, 'package.json')
    writeFileSync(manifestPath, '{\r\n    "name": "app",\r\n    "scripts": {\r\n        "dev": "nuxt dev"\r\n    }\r\n}\r\n')

    await run(['init'])

    const written = readFileSync(manifestPath, 'utf-8')
    expect(written).toContain('{\r\n    "name": "app",\r\n    "scripts": {\r\n        "dev": "nuxt-backend dev"\r\n    },')
    expect(written).toMatch(/\r\n {4}"dependencies": \{\r\n {8}"convex": /)
    expect(written.replaceAll('\r\n', '')).not.toMatch(/[\r\n]/)
  })

  it('declares convex in the app manifest, once, and leaves an existing range alone', async () => {
    // A peer dependency is installed by the package manager but never written
    // to the app's package.json — and `npx convex dev` refuses to run until
    // it is. The temp dir has no installed copy, so the range falls back to
    // this package's own peer range.
    const manifestPath = join(rootDir, 'package.json')
    writeFileSync(manifestPath, '{\n  "name": "app",\n  "dependencies": {\n    "nuxt": "^4.5.2"\n  }\n}\n')

    await run(['init'])

    const written = JSON.parse(readFileSync(manifestPath, 'utf-8')) as { dependencies: Record<string, string> }
    expect(Object.keys(written.dependencies)).toStrictEqual(['convex', 'nuxt'])
    expect(written.dependencies.convex).toMatch(/^>=1\.\d+\.\d+ <2$/)
    expect(readFileSync(manifestPath, 'utf-8')).toMatch(/^\{\n {2}"name"/)

    const logs = vi.mocked(console.log).mock.calls.flat().join('\n')
    expect(logs).toContain('Added convex@')

    writeFileSync(manifestPath, JSON.stringify({ name: 'app', dependencies: { convex: '^1.0.0' } }))
    vi.mocked(console.log).mockClear()
    await run(['init'])
    expect((JSON.parse(readFileSync(manifestPath, 'utf-8')) as { dependencies: Record<string, string> }).dependencies.convex).toBe('^1.0.0')
    expect(vi.mocked(console.log).mock.calls.flat().join('\n')).not.toContain('Added convex@')
  })

  it('points a plain nuxt dev script at nuxt-backend dev, and says to run it', async () => {
    const manifestPath = join(rootDir, 'package.json')
    writeFileSync(manifestPath, JSON.stringify({ name: 'app', scripts: { dev: 'nuxt dev --port 3001', build: 'nuxt build' }, dependencies: { convex: '^1.0.0' }, devDependencies: { '@modelcontextprotocol/sdk': '^1.0.0' } }, null, 2))

    await run(['init'])

    expect((JSON.parse(readFileSync(manifestPath, 'utf-8')) as { scripts: Record<string, string> }).scripts).toEqual({ dev: 'nuxt-backend dev --port 3001', build: 'nuxt build' })
    const logs = vi.mocked(console.log).mock.calls.flat().join('\n')
    expect(logs).toContain('Set scripts.dev to `nuxt-backend dev --port 3001`')
    expect(logs).toMatch(/^ {2}npm run dev +# the first run sets up your Convex dev deployment/m)
    expect(logs).not.toContain('npm install ')
  })

  it('keeps a dev script the app wrote itself, and names the command instead', async () => {
    const manifestPath = join(rootDir, 'package.json')
    writeFileSync(manifestPath, JSON.stringify({ name: 'app', scripts: { dev: 'nuxt dev && echo done' }, dependencies: { convex: '^1.0.0' } }))

    await run(['init'])

    expect((JSON.parse(readFileSync(manifestPath, 'utf-8')) as { scripts: Record<string, string> }).scripts.dev).toBe('nuxt dev && echo done')
    expect(vi.mocked(console.log).mock.calls.flat().join('\n')).toMatch(/^ {2}npx nuxt-backend dev +#/m)
  })

  it('falls back to printed instructions without a nuxt.config', async () => {
    await run(['init'])
    expect(existsSync(join(rootDir, 'backend/backend.ts'))).toBe(true)
    const logs = vi.mocked(console.log).mock.calls.flat().join('\n')
    expect(logs).toContain('Add the module yourself')
  })

  it('re-running init repairs missing files without touching customized ones', async () => {
    await run(['init'])

    const backendPath = join(rootDir, 'backend/backend.ts')
    writeFileSync(backendPath, '// customized')
    rmSync(join(rootDir, 'backend/http.ts'))

    await run(['init'])

    expect(readFileSync(join(rootDir, 'backend/http.ts'), 'utf-8')).toBe(MANAGED_FILE_TEMPLATES['http.ts'])
    expect(readFileSync(backendPath, 'utf-8')).toBe('// customized')
  })
})

describe('doctor', () => {
  // The temp dir has no `convex` installed, and no unit test falls back to this
  // repository's (test/setup/convex-cli.ts), so the deployment probes resolve
  // to "unreachable" at once.
  it('reports findings as json and flags missing codegen', async () => {
    await run(['doctor', '--json'])

    const output = vi.mocked(console.log).mock.calls.flat().join('\n')
    const report = JSON.parse(output) as { data: { findings: Array<{ id: string, status: string }> } }
    const codegen = report.data.findings.find(finding => finding.id === 'convex-codegen')
    expect(codegen?.status).toBe('warn')
    expect(report.data.findings.some(finding => finding.id === 'auth-secret')).toBe(true)
  })

  it('names its schema and gives each finding a capability and a docs link', async () => {
    await run(['doctor', '--json'])

    const report = JSON.parse(vi.mocked(console.log).mock.calls.flat().join('\n')) as { schema: string, data: { findings: Array<{ id: string, capability: string, docs: string }> } }
    expect(report.schema).toBe('https://nuxt-backend.dev/schemas/doctor.json')
    expect(report.data.findings.find(finding => finding.id === 'auth-secret')).toMatchObject({ capability: 'auth', docs: 'https://nuxt-backend.dev/d/auth-secret' })
  })

  it('checks only the capabilities --only names', async () => {
    const fetchMock = vi.fn(async (_url: string | URL) => new Response('', { status: 400 }))
    vi.stubGlobal('fetch', fetchMock)
    writeFileSync(join(rootDir, '.env.local'), 'NUXT_PUBLIC_BACKEND_SITE_URL=https://demo.convex.site\n')

    await run(['doctor', '--json', '--only', 'email,auth'])

    const report = JSON.parse(vi.mocked(console.log).mock.calls.flat().join('\n')) as { data: { findings: Array<{ id: string, capability: string }> } }
    expect(new Set(report.data.findings.map(finding => finding.capability))).toEqual(new Set(['email', 'auth']))
    // The billing route was never probed, and codegen never checked.
    expect(fetchMock.mock.calls.map(([url]) => String(url))).toEqual(['https://demo.convex.site/email/events'])
    expect(report.data.findings.some(finding => finding.id === 'convex-codegen')).toBe(false)
    vi.unstubAllGlobals()
  })

  it('refuses a capability --only does not know, and the names a release renamed', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    await run(['doctor', '--only', 'payments,workspaces'])

    expect(error.mock.calls.flat().join('\n')).toContain('payments, workspaces is not a capability. Capabilities: auth, data, jobs, billing, email, notifications, ai, protection, monitoring, flags, analytics, hosting.')
    error.mockRestore()
    expect(process.exitCode).toBe(2)
  })

  it('warns about the base module\'s convex dev --start script', async () => {
    writeFileSync(join(rootDir, 'package.json'), JSON.stringify({ name: 'app', scripts: { dev: `convex dev --start "nuxt dev"` } }))

    await run(['doctor', '--json'])

    const report = JSON.parse(vi.mocked(console.log).mock.calls.flat().join('\n')) as { data: { findings: Array<{ id: string, status: string, fix: string }> } }
    expect(report.data.findings.find(finding => finding.id === 'dev-script')).toMatchObject({ status: 'warn', fix: expect.stringContaining('doctor --fix') })
  })

  it('reads env from .env.local (weak secret fails, exit code 1)', async () => {
    writeFileSync(join(rootDir, '.env.local'), 'AUTH_SECRET=changeme\n')

    await run(['doctor', '--json'])

    const output = vi.mocked(console.log).mock.calls.flat().join('\n')
    const report = JSON.parse(output) as { ok: boolean, command: string, errors: Array<{ code: string, docs: string }>, data: { findings: Array<{ id: string, status: string }> } }
    expect(report.data.findings.find(finding => finding.id === 'auth-secret')?.status).toBe('fail')
    // The envelope: a failing finding is an error too, and ok is false exactly when the exit code is not 0.
    expect(report).toMatchObject({ ok: false, command: 'doctor' })
    expect(report.errors).toContainEqual(expect.objectContaining({ code: 'auth-secret', docs: 'https://nuxt-backend.dev/d/auth-secret' }))
    expect(process.exitCode).toBe(1)
  })

  it('probes webhook routes when a site URL is configured', async () => {
    writeFileSync(join(rootDir, '.env.local'), 'NUXT_PUBLIC_BACKEND_SITE_URL=https://demo.convex.site\n')
    const fetchMock = vi.fn(async (url: string | URL) => {
      // Billing mounted (empty probe rejected by signature check), email not.
      return String(url).includes('/billing/events')
        ? new Response('bad signature', { status: 400 })
        : new Response('not found', { status: 404 })
    })
    vi.stubGlobal('fetch', fetchMock)

    try {
      await run(['doctor', '--json'])
    }
    finally {
      vi.unstubAllGlobals()
    }

    const output = vi.mocked(console.log).mock.calls.flat().join('\n')
    const report = JSON.parse(output) as { data: { findings: Array<{ id: string, status: string }> } }
    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect(report.data.findings.find(finding => finding.id === 'billing-webhook-route')?.status).toBe('pass')
    expect(report.data.findings.find(finding => finding.id === 'email-webhook-route')?.status).toBe('fail')
    expect(report.data.findings.find(finding => finding.id === 'ai-stream-route')?.status).toBe('fail')
    expect(process.exitCode).toBe(1)
  })

  it('reports a fail-closed route as a warning, and as a failure under production posture', async () => {
    // A fresh dev deployment has its routes mounted and no provider webhooks
    // yet — the designed degradation the *_WEBHOOK_SECRET findings also
    // report, and not a reason for the first `doctor` to exit 1.
    // The site URL comes from the process env, as a host sets it: under
    // --prod, .env.local's URLs name the dev deployment and are not probed.
    vi.stubEnv('NUXT_PUBLIC_BACKEND_SITE_URL', 'https://demo.convex.site')
    vi.stubGlobal('fetch', vi.fn(async () => new Response('secret not set', { status: 503 })))
    const statuses = async (args: string[]) => {
      vi.mocked(console.log).mockClear()
      process.exitCode = undefined
      await run(args)
      const report = JSON.parse(vi.mocked(console.log).mock.calls.flat().join('\n')) as { data: { findings: Array<{ id: string, status: string }> } }
      return {
        billing: report.data.findings.find(finding => finding.id === 'billing-webhook-route')?.status,
        email: report.data.findings.find(finding => finding.id === 'email-webhook-route')?.status,
        exitCode: process.exitCode,
      }
    }
    try {
      expect(await statuses(['doctor', '--json'])).toStrictEqual({ billing: 'warn', email: 'warn', exitCode: undefined })
      expect(await statuses(['doctor', '--json', '--prod'])).toMatchObject({ billing: 'fail', email: 'fail', exitCode: 1 })
    }
    finally {
      vi.unstubAllGlobals()
      vi.unstubAllEnvs()
    }
  })
})

describe('doctor --fix', () => {
  const logged = () => vi.mocked(console.log).mock.calls.flat().join('\n')

  it('restores a deleted managed file', async () => {
    scaffoldBackendFiles(rootDir, { log: () => {} })
    const target = join(rootDir, 'backend/http.ts')
    const scaffolded = readFileSync(target, 'utf-8')
    rmSync(target)

    await run(['doctor', '--fix'])

    expect(readFileSync(target, 'utf-8')).toBe(scaffolded)
  })

  it('never overwrites a file you changed', async () => {
    scaffoldBackendFiles(rootDir, { log: () => {} })
    const target = join(rootDir, 'backend/backend.ts')
    writeFileSync(target, '// customized\n')
    const own = join(rootDir, 'backend/convex.config.ts')
    writeFileSync(own, MANAGED_FILE_TEMPLATES['convex.config.ts'].split('\n').slice(1).join('\n'))

    await run(['doctor', '--fix'])

    expect(readFileSync(own, 'utf-8')).toBe(MANAGED_FILE_TEMPLATES['convex.config.ts'].split('\n').slice(1).join('\n'))

    expect(readFileSync(target, 'utf-8')).toBe('// customized\n')
  })

  it('points a dev script that stalls on a new deployment at nuxt-backend dev', async () => {
    writeFileSync(join(rootDir, 'package.json'), JSON.stringify({ name: 'app', scripts: { dev: `convex dev --start "nuxt dev"` } }))

    await run(['doctor', '--fix'])

    const manifest = JSON.parse(readFileSync(join(rootDir, 'package.json'), 'utf-8')) as { scripts: { dev: string } }
    expect(manifest.scripts.dev).toMatch(/^nuxt-backend dev/)
    expect(logged()).toContain('doctor --fix: scripts.dev →')
  })

  it('says so when no deployment is reachable, and pushes nothing', async () => {
    await run(['doctor', '--fix'])

    expect(logged()).toContain('doctor --fix: no deployment reachable — env not pushed.')
  })

  it('keeps stdout one JSON document with --json: the files it restores are reported on stderr', async () => {
    scaffoldBackendFiles(rootDir, { log: () => {} })
    rmSync(join(rootDir, 'backend/http.ts'))
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})

    await run(['doctor', '--fix', '--json'])

    const report = JSON.parse(logged()) as { data: { findings: Array<{ id: string }> } }
    expect(report.data.findings.length).toBeGreaterThan(0)
    expect(error.mock.calls.flat().join('\n')).toContain('Created backend/http.ts')
    expect(existsSync(join(rootDir, 'backend/http.ts'))).toBe(true)
  })
})

describe('doctor — billing catalog', () => {
  // The catalog is imported for real (that is how `billing sync` reads it), so
  // the fixture stays import-free: `defineCatalog` is identity anyway.
  function writeCatalog(source: string) {
    mkdirSync(join(rootDir, 'backend'), { recursive: true })
    writeFileSync(join(rootDir, 'backend/billing.catalog.ts'), source)
  }

  async function doctorFindings(): Promise<Array<{ id: string, status: string, message: string }>> {
    await run(['doctor', '--json'])
    const output = vi.mocked(console.log).mock.calls.flat().join('\n')
    return (JSON.parse(output) as { data: { findings: Array<{ id: string, status: string, message: string }> } }).data.findings
  }

  /** Every finding id the catalog cross-checks can produce. */
  const CATALOG_FINDINGS = [
    'billing-meter-usage',
    'billing-organization',
    'billing-multiple-subscriptions',
    'billing-proration',
    'billing-feature-grace',
    'billing-trial-abuse',
    'billing-portal',
    'billing-feature-flags',
  ]

  it('says nothing about billing when no catalog is declared', async () => {
    const findings = await doctorFindings()
    expect(findings.filter(finding => CATALOG_FINDINGS.includes(finding.id))).toEqual([])
  })

  it('checks the catalog alone when no access token is visible, and skips the provider half', async () => {
    writeCatalog('export default { meters: { credits: {}, tokens: {} }, plans: { pro: { name: \'Pro\', interval: \'month\', price: 2900, credits: { meter: \'credits\', units: 500 } } } }\n')

    const findings = await doctorFindings()

    // Nothing grants or bills `tokens`.
    expect(findings.find(finding => finding.id === 'billing-meter-usage')?.status).toBe('warn')
    expect(findings.some(finding => finding.id === 'billing-organization')).toBe(false)
    expect(findings.some(finding => finding.id === 'billing-proration')).toBe(false)
  })

  it('reports the provider checks as skipped when the token is refused', async () => {
    writeCatalog('export default { plans: { pro: { name: \'Pro\', interval: \'month\', price: 2900 } } }\n')
    writeFileSync(join(rootDir, '.env.local'), 'BILLING_ACCESS_TOKEN=polar_oat_expired\n')

    const findings = await doctorFindings()

    const organization = findings.find(finding => finding.id === 'billing-organization')
    expect(organization?.status).toBe('warn')
    expect(organization?.message).toContain('BILLING_ACCESS_TOKEN')
    expect(findings.some(finding => finding.id === 'billing-portal')).toBe(false)
  })
})
