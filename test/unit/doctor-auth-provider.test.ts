import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runDoctorChecks } from '../../src/doctor'

// `auth-provider`: doctor says once that a Convex Auth app is sign-in only,
// and that the checks of Better Auth's env and pages do not apply to it.

vi.mock('#hub/convex-cli', () => ({
  runConvex: vi.fn(async (_rootDir: string, args: string[]) => {
    if (args[0] === 'env') return { stdout: '', stderr: '' }
    if (args[0] === 'function-spec') return { stdout: JSON.stringify({ functions: [] }), stderr: '' }
    return { stdout: '{}', stderr: '' }
  }),
}))

let rootDir: string

function app(nuxtConfig: string) {
  writeFileSync(join(rootDir, '.env.local'), 'CONVEX_DEPLOYMENT=dev:happy-otter-123\n')
  mkdirSync(join(rootDir, 'backend/_generated'), { recursive: true })
  writeFileSync(join(rootDir, 'nuxt.config.ts'), nuxtConfig)
}

beforeEach(() => {
  for (const name of ['CONVEX_DEPLOYMENT', 'CONVEX_DEPLOY_KEY', 'NUXT_PUBLIC_BACKEND_URL']) vi.stubEnv(name, undefined)
  rootDir = mkdtempSync(join(tmpdir(), 'doctor-auth-provider-'))
  vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 401 })))
})

afterEach(() => {
  rmSync(rootDir, { recursive: true, force: true })
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

async function authProvider(only?: Parameters<typeof runDoctorChecks>[1]['only']) {
  return (await runDoctorChecks(rootDir, { prod: false, only })).filter(entry => entry.id === 'auth-provider')
}

describe('auth-provider', () => {
  it('warns that a Convex Auth app is sign-in only, with the guide', async () => {
    app(`export default { backend: { auth: 'convex-auth' } }\n`)
    const [found, ...rest] = await authProvider()
    expect(rest).toEqual([])
    expect(found).toMatchObject({ status: 'warn', capability: 'auth' })
    expect(found!.message).toContain('workspaces, billing, AI credits and the account features are off')
    expect(found!.message).toContain('do not apply, and are left out')
    expect(found!.fixHint).toContain('https://nuxt-backend.dev/docs/build/auth/convex-auth')
  })

  it('reports under `--only auth`, and not under another capability', async () => {
    app(`export default { backend: { auth: 'convex-auth' } }\n`)
    expect(await authProvider(['auth'])).toHaveLength(1)
    expect(await authProvider(['data'])).toEqual([])
  })

  it('reads the option passed inline in modules too', async () => {
    app(`export default { modules: [['nuxt-backend', { auth: 'convex-auth' }]] }\n`)
    expect(await authProvider()).toHaveLength(1)
  })

  it('says nothing for a Better Auth app', async () => {
    app(`export default { backend: {} }\n`)
    expect(await authProvider()).toEqual([])
  })

  it('leaves out the checks of Better Auth and billing, which do not apply', async () => {
    const skipped = (ids: string[]) => ids.filter(id => ['auth-secret', 'site-url', 'backend-site-url'].includes(id) || id.startsWith('billing-'))
    app(`export default { backend: {} }\n`)
    expect(skipped((await runDoctorChecks(rootDir, { prod: false })).map(entry => entry.id))).toEqual(expect.arrayContaining(['auth-secret', 'site-url', 'billing-access']))
    app(`export default { backend: { auth: 'convex-auth' } }\n`)
    const found = await runDoctorChecks(rootDir, { prod: false })
    expect(skipped(found.map(entry => entry.id))).toEqual([])
    expect(found.some(entry => entry.capability === 'billing')).toBe(false)
    expect(await runDoctorChecks(rootDir, { prod: false, only: ['billing'] })).toEqual([])
  })

  it('checks no backend.ts, generated config, managed file or lock, which Convex Auth mode does not run', async () => {
    const layout = ['backend-file', 'config-file', 'managed-files', 'api-lock']
    app(`export default { backend: { auth: 'convex-auth' } }\n`)
    writeFileSync(join(rootDir, 'backend/auth.ts'), 'export {}\n')
    expect((await runDoctorChecks(rootDir, { prod: false })).filter(entry => layout.includes(entry.id))).toEqual([])
    app(`export default { backend: {} }\n`)
    expect((await runDoctorChecks(rootDir, { prod: false })).map(entry => entry.id)).toContain('backend-file')
  })
})
