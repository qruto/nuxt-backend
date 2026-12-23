import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Nuxt } from '@nuxt/schema'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildCapabilities, detectCapabilities } from '../../src/nuxt/capabilities'

// One answer for which domains exist, read from the backend file's options
// and codegen's module list, never from a file's text.

let root: string | undefined
afterEach(() => root && rmSync(root, { recursive: true, force: true }))

const app = () => {
  root = mkdtempSync(join(tmpdir(), 'nb-capabilities-'))
  mkdirSync(join(root, 'backend/_generated'), { recursive: true })
  return root
}
const write = (path: string, text: string) => writeFileSync(join(root!, path), text)
const backend = (options: string) => write('backend/backend.ts', `import { defineBackend } from 'nuxt-backend/server'\nimport { config } from './config.generated'\n\nexport * from 'nuxt-backend/api'\nexport const backend = defineBackend(${options})\n`)
const api = (modules: string[]) => write('backend/_generated/api.d.ts', `declare const fullApi: ApiFromModules<{\n${modules.map(name => `  ${name}: typeof ${name};`).join('\n')}\n}>;\n`)

describe('the build\'s capabilities', () => {
  it('has none but sign-in without a backend file', async () => {
    expect(await detectCapabilities(app())).toEqual({ billing: false, notifications: false, reports: false, jobs: false })
  })

  it('reads billing and reports from the options backend.ts spells out', async () => {
    app()
    backend('config')
    expect(await detectCapabilities(root!)).toEqual({ billing: false, notifications: true, reports: false, jobs: false })
    backend('{ ...config, billing: { plans }, admin: { reports: true } }')
    expect(await detectCapabilities(root!)).toMatchObject({ billing: true, notifications: true, reports: true })
  })

  it('finds the job queue in codegen\'s modules, not in the text of jobs.ts', async () => {
    app()
    backend('config')
    // A jobs.ts that never names backend.ai.defineQueue still is the jobs module codegen lists.
    write('backend/jobs.ts', 'export { queue as default } from \'./queue\'\n')
    api(['backend', 'jobs'])
    expect((await detectCapabilities(root!)).jobs).toBe(true)
    api(['backend'])
    expect((await detectCapabilities(root!)).jobs).toBe(false)
  })

  it('takes the file for the module before the first codegen', async () => {
    app()
    backend('config')
    expect((await detectCapabilities(root!)).jobs).toBe(false)
    write('backend/jobs.ts', 'export const queue = makeQueue()\n')
    expect((await detectCapabilities(root!)).jobs).toBe(true)
  })
})

describe('a dev server', () => {
  it('restarts when backend.ts turns billing on, and not on any other edit', async () => {
    app()
    backend('config')
    const closers: Array<() => void> = []
    const callHook = vi.fn(async () => {})
    const nuxt = { options: { rootDir: root!, dev: true, test: false, runtimeConfig: { public: {} } }, callHook, hook: (_name: string, run: () => void) => closers.push(run) } as unknown as Nuxt
    expect((await buildCapabilities(nuxt)).billing).toBe(false)
    await vi.waitFor(() => expect(closers).toHaveLength(1))
    backend('{ ...config, email: { from: \'a@example.com\' } }')
    await new Promise(resolve => setTimeout(resolve, 600))
    expect(callHook).not.toHaveBeenCalled()
    backend('{ ...config, billing: { plans } }')
    await vi.waitFor(() => expect(callHook).toHaveBeenCalledExactlyOnceWith('restart'), { timeout: 5000 })
    closers[0]!()
  })
})
