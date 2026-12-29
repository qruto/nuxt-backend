import { type EffectScope, effectScope, nextTick } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useNuxtApp } from '#imports'

// The monitoring preset's browser plugin, over a stand-in for the SDK:
// session replay only while this browser allows the `replay` purpose (and
// only when the app lists it), stopped without sending what it held when
// the visitor withdraws; and the feedback widget when the app config turns
// it on, in the words of the `feedback` labels, asking for no name, address
// or screenshot. Both integrations load on demand, so each check waits for
// the import to land.

const sdk = vi.hoisted(() => {
  const replay = {
    mode: undefined as string | undefined,
    getRecordingMode: () => replay.mode,
    stop: vi.fn(async () => {
      replay.mode = undefined
    }),
    startBuffering: vi.fn(() => {
      replay.mode = 'buffer'
    }),
  }
  return {
    replay,
    added: [] as Array<{ name: string, options: Record<string, unknown> }>,
    installed: false,
    /** Where the SDK keeps its recorder's options. */
    recorder: { _recordingOptions: {} } as object,
  }
})

vi.mock('@sentry/nuxt', () => ({
  getClient: () => ({ emit: () => {}, getIntegrationByName: (name: string) => (name === 'Replay' && sdk.installed ? sdk.replay : undefined) }),
  replayIntegration: (options: Record<string, unknown>) => ({ name: 'Replay', options, ...sdk.recorder }),
  feedbackIntegration: (options: Record<string, unknown>) => ({ name: 'Feedback', options }),
  addIntegration: (integration: { name: string, options: Record<string, unknown> }) => {
    sdk.added.push(integration)
    if (integration.name === 'Replay') {
      sdk.installed = true
      sdk.replay.mode = 'buffer'
    }
  },
}))

const config = vi.hoisted(() => ({ value: {} as Record<string, unknown> }))
vi.mock('../../src/runtime/core/composables/use-backend-config', () => ({ useBackendConfig: () => config.value }))

// The session, which only a choice an account made is held against.
const session = vi.hoisted(() => ({ reads: 0, state: undefined as unknown as { value: { isPending: boolean, data: unknown } } }))
vi.mock('#hub/auth-session', async () => {
  const { ref } = await import('vue')
  session.state = ref({ isPending: true, data: null as unknown })
  return {
    useAuthSession: () => {
      session.reads += 1
      return { session: session.state }
    },
  }
})
await import('#hub/auth-session')

const { default: plugin, applyReplay, replayControls } = await import('../../src/runtime/monitoring/sdk/observe.client')
const { handOver } = await import('../../src/runtime/monitoring/sdk/handoff')
// The SDK started with the app: the package's plugins have it from the first.
handOver(await import('@sentry/nuxt'))
const { STORAGE_CHOICE_STATE } = await import('../../src/runtime/auth/utils/storage-choice')
const { encodeChoice } = await import('../../src/convex/auth/account/consent')

let scope: EffectScope | undefined

/** Run the plugin's setup in the test app, as Nuxt would, its watchers in a scope each test stops. */
async function install() {
  const app = useNuxtApp()
  scope = effectScope()
  await scope.run(() => app.runWithContext(() => (plugin as unknown as { setup: () => void }).setup()))
  return app
}

beforeEach(() => {
  sdk.added.length = 0
  sdk.installed = false
  sdk.replay.mode = undefined
  sdk.replay.stop.mockClear()
  sdk.replay.startBuffering.mockClear()
  useNuxtApp().payload.state[`$s${STORAGE_CHOICE_STATE}`] = undefined
})

afterEach(() => {
  scope?.stop()
  config.value = {}
})

describe('session replay', () => {
  it('waits for the visitor to allow it, and stops without sending what it held when they withdraw', async () => {
    config.value = { consent: { purposes: ['replay'] } }
    const app = await install()
    expect(sdk.added).toEqual([])
    app.payload.state[`$s${STORAGE_CHOICE_STATE}`] = encodeChoice(['preferences', 'replay'], null)
    await vi.waitFor(() => expect(sdk.added).toMatchObject([{ name: 'Replay', options: { maskAllText: true, maskAllInputs: true, blockAllMedia: true } }]))
    app.payload.state[`$s${STORAGE_CHOICE_STATE}`] = encodeChoice(['preferences'], null)
    await nextTick()
    expect(sdk.replay.stop).toHaveBeenCalledWith({ flush: false })
    app.payload.state[`$s${STORAGE_CHOICE_STATE}`] = encodeChoice(['replay'], null)
    await nextTick()
    expect(sdk.replay.startBuffering).toHaveBeenCalledOnce()
    expect(sdk.added).toHaveLength(1)
    // A visitor's own answer needs no session, so none is loaded for it.
    expect(session.reads).toBe(0)
  })

  it('runs only for the account that allowed it, and stops when that person signs out', async () => {
    config.value = { consent: { purposes: ['replay'] } }
    session.state.value = { isPending: true, data: null }
    const app = await install()
    app.payload.state[`$s${STORAGE_CHOICE_STATE}`] = encodeChoice(['replay'], 'ada')
    await vi.waitFor(() => expect(session.reads).toBe(1))
    await nextTick()
    expect(sdk.added).toEqual([])
    session.state.value = { isPending: false, data: { user: { id: 'bob' } } }
    await nextTick()
    expect(sdk.added).toEqual([])
    session.state.value = { isPending: false, data: { user: { id: 'ada' } } }
    await vi.waitFor(() => expect(sdk.added).toHaveLength(1))
    session.state.value = { isPending: false, data: null }
    await nextTick()
    expect(sdk.replay.stop).toHaveBeenCalledWith({ flush: false })
  })

  it('never starts when the app does not list the purpose, whatever the cookie says', async () => {
    const app = await install()
    app.payload.state[`$s${STORAGE_CHOICE_STATE}`] = encodeChoice(['replay'], null)
    await nextTick()
    expect(sdk.added).toEqual([])
  })

  it('records nothing with an SDK whose recorder it can\'t scrub', async () => {
    const recorder = sdk.recorder
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    sdk.recorder = {}
    await applyReplay(true, replayControls(await import('@sentry/nuxt'), () => true))
    expect(sdk.added).toEqual([])
    sdk.recorder = recorder
    error.mockRestore()
  })

  it('does nothing to stop when it never ran', async () => {
    await applyReplay(false, replayControls(await import('@sentry/nuxt'), () => true))
    expect(sdk.replay.stop).not.toHaveBeenCalled()
  })

  it('adds nothing when the visitor withdraws while it loads', async () => {
    let arrive: (load: (options: Record<string, unknown>) => { name: string, options: Record<string, unknown> }) => void = () => {}
    const added: unknown[] = []
    const controls = {
      getReplay: () => undefined,
      addIntegration: (integration: unknown) => added.push(integration),
      loadReplay: () => new Promise(resolve => arrive = resolve),
    }
    const allowing = applyReplay(true, controls as never)
    await applyReplay(false, controls as never)
    arrive(options => ({ name: 'Replay', options }))
    await allowing
    expect(added).toEqual([])
  })
})

describe('the feedback widget', () => {
  it('is added when the app config turns it on, asking for no name, address or screenshot, in the labels\' words', async () => {
    config.value = { monitoring: { feedback: true }, labels: { feedback: { trigger: 'Something broke?' } } }
    await install()
    await vi.waitFor(() => expect(sdk.added).toHaveLength(1))
    expect(sdk.added).toEqual([{
      name: 'Feedback',
      options: expect.objectContaining({
        showName: false,
        showEmail: false,
        enableScreenshot: false,
        triggerLabel: 'Something broke?',
        formTitle: 'Report a problem',
        submitButtonLabel: 'Send report',
        successMessageText: 'Thank you. Your report reached the team.',
      }),
    }])
  })

  it('stays off by default', async () => {
    await install()
    expect(sdk.added).toEqual([])
  })
})
