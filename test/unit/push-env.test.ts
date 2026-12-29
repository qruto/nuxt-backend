import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { arePushKeys } from '../../src/convex/email/notifications/web-push'
import { readEnvFiles } from '../../src/deployment'
import { planEnvPush, pushKeysToGenerate, writeLocalEnv } from '../../src/env-push'

// `env push` and the web push key pair: generated where the deployment has
// none, kept in .env.local for the dev deployment, a pair of its own for
// production, and never replaced once set.

describe('the web push key pair', () => {
  it('is generated for a dev deployment without one, and provisioned with it', async () => {
    const generated = (await pushKeysToGenerate([], {}, { dev: true }))!
    expect(arePushKeys({ publicKey: generated.PUSH_PUBLIC_KEY, privateKey: generated.PUSH_PRIVATE_KEY })).toBe(true)
    const actions = planEnvPush({ deployedNames: ['AUTH_SECRET', 'SITE_URL'], localEnv: {}, dev: true, generated })
    expect(actions).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'PUSH_PUBLIC_KEY', action: 'provision', value: generated.PUSH_PUBLIC_KEY, detail: expect.stringContaining('kept in .env.local') }),
      expect.objectContaining({ name: 'PUSH_PRIVATE_KEY', action: 'provision', value: generated.PUSH_PRIVATE_KEY }),
    ]))
  })

  it('forwards the pair .env.local holds to the dev deployment, and generates none', async () => {
    const local = { PUSH_PUBLIC_KEY: 'BPub', PUSH_PRIVATE_KEY: 'priv' }
    expect(await pushKeysToGenerate([], local, { dev: true })).toBeNull()
    expect(planEnvPush({ deployedNames: [], localEnv: local, dev: true })).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'PUSH_PUBLIC_KEY', action: 'forward', value: 'BPub' }),
    ]))
  })

  it('gives production a pair of its own, never .env.local\'s', async () => {
    const local = { PUSH_PUBLIC_KEY: 'BPub', PUSH_PRIVATE_KEY: 'priv' }
    const generated = (await pushKeysToGenerate([], local, { dev: false }))!
    expect(generated.PUSH_PUBLIC_KEY).not.toBe('BPub')
    const actions = planEnvPush({ deployedNames: [], localEnv: local, dev: false, generated })
    expect(actions.find(action => action.name === 'PUSH_PUBLIC_KEY')).toMatchObject({ action: 'provision', value: generated.PUSH_PUBLIC_KEY, detail: expect.stringContaining('back it up') })
    expect(actions.some(action => action.value === 'BPub' || action.value === 'priv')).toBe(false)
  })

  it('never replaces a pair the deployment has: new keys would orphan every subscribed device', async () => {
    expect(await pushKeysToGenerate(['PUSH_PUBLIC_KEY', 'PUSH_PRIVATE_KEY'], {}, { dev: false })).toBeNull()
    expect(planEnvPush({ deployedNames: ['PUSH_PUBLIC_KEY', 'PUSH_PRIVATE_KEY'], localEnv: {}, dev: false }).find(action => action.name === 'PUSH_PUBLIC_KEY')).toMatchObject({ action: 'skip' })
  })

  const pushActions = (actions: ReturnType<typeof planEnvPush>) => Object.fromEntries(actions.filter(action => action.name.startsWith('PUSH_')).map(({ name, action, value }) => [name, { action, value }]))

  it.each(['PUSH_PUBLIC_KEY', 'PUSH_PRIVATE_KEY'])('replaces both halves where a deployment holds %s alone, since the other is lost', async (held) => {
    for (const dev of [true, false]) {
      const generated = (await pushKeysToGenerate([held], {}, { dev }))!
      expect(arePushKeys({ publicKey: generated.PUSH_PUBLIC_KEY, privateKey: generated.PUSH_PRIVATE_KEY })).toBe(true)
      const written = pushActions(planEnvPush({ deployedNames: [held], localEnv: {}, dev, generated }))
      for (const name of ['PUSH_PUBLIC_KEY', 'PUSH_PRIVATE_KEY']) expect(written[name]).toEqual({ action: name === held ? 'update' : 'provision', value: generated[name] })
    }
  })

  it('sends .env.local\'s pair whole over half of one on the dev deployment', async () => {
    const local = { PUSH_PUBLIC_KEY: 'BPub', PUSH_PRIVATE_KEY: 'priv' }
    expect(await pushKeysToGenerate(['PUSH_PUBLIC_KEY'], local, { dev: true })).toBeNull()
    expect(pushActions(planEnvPush({ deployedNames: ['PUSH_PUBLIC_KEY'], localEnv: local, dev: true }))).toEqual({
      PUSH_PUBLIC_KEY: { action: 'update', value: 'BPub' },
      PUSH_PRIVATE_KEY: { action: 'forward', value: 'priv' },
    })
  })

  it('takes half a pair in .env.local for none: the new pair goes out, and stays there, whole', async () => {
    const rootDir = mkdtempSync(join(tmpdir(), 'push-env-'))
    try {
      writeFileSync(join(rootDir, '.env.local'), 'EMAIL_API_KEY=re_1\nCONVEX_DEPLOYMENT=dev:happy-otter-123\nPUSH_PUBLIC_KEY=BOld\n')
      const generated = (await pushKeysToGenerate([], readEnvFiles(rootDir), { dev: true }))!
      expect(pushActions(planEnvPush({ deployedNames: [], localEnv: readEnvFiles(rootDir), dev: true, generated })).PUSH_PUBLIC_KEY).toEqual({ action: 'provision', value: generated.PUSH_PUBLIC_KEY })
      writeLocalEnv(rootDir, generated)
      expect(readEnvFiles(rootDir)).toEqual({ EMAIL_API_KEY: 're_1', CONVEX_DEPLOYMENT: 'dev:happy-otter-123', ...generated })
    }
    finally {
      rmSync(rootDir, { recursive: true, force: true })
    }
  })
})
