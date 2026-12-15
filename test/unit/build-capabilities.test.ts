import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { detectCapabilities } from '../../src/nuxt/capabilities'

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
