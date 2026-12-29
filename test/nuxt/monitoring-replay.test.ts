import { effectScope, type EffectScope } from 'vue'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { useNuxtApp } from '#imports'

// What a session replay lets out of the browser, over the SDK itself: its own
// recorder and feedback widget, started as the package starts them, with a
// transport that keeps every envelope instead of sending it.

vi.mock('@sentry/nuxt', () => import('../../node_modules/@sentry/nuxt/build/esm/index.client.js' as string))

const config = vi.hoisted(() => ({ value: { labels: {} } as Record<string, unknown> }))
vi.mock('../../src/runtime/core/composables/use-backend-config', () => ({ useBackendConfig: () => config.value }))

/** As `randomToken()` makes one. */
const TOKEN = 'q7Vb_2XwLr-9TzKe0MnYh4PdGs8JfAuC1iRo6EtBx3W'

const { default: plugin } = await import('../../src/runtime/monitoring/sdk/observe.client')
const { handOver } = await import('../../src/runtime/monitoring/sdk/handoff')
const { startSdk } = await import('../../src/runtime/monitoring/sdk/start')
const { REPLAY } = await import('../../src/runtime/monitoring/sdk/preset')
const { STORAGE_CHOICE_STATE, useStorageChoice, writeStorageChoice } = await import('../../src/runtime/auth/utils/storage-choice')

interface Replay { getRecordingMode: () => string | undefined, startBuffering: () => void, stop: (options: { flush: boolean }) => Promise<void> }

const sent: string[] = []
let sdk: ReturnType<typeof startSdk>
let scope: EffectScope
const replay = () => sdk.getClient()?.getIntegrationByName('Replay') as unknown as Replay | undefined
const mode = () => replay()?.getRecordingMode()
const replays = () => sent.filter(envelope => envelope.includes('"replay_event"'))
const settle = (ms = 50) => new Promise(resolve => setTimeout(resolve, ms))

let failures = 0
/** An error reported, and what the recorder sends because of it. Each its own: the SDK drops a repeat. */
async function fail() {
  sdk.captureException(new Error(`boom ${++failures}`))
  await vi.waitFor(() => expect(sent.some(envelope => envelope.includes(`boom ${failures}`))).toBe(true))
  await settle()
}

beforeAll(async () => {
  // The recorder runs in a browser alone, which this names one to it, and patches two lists the test DOM leaves out.
  Object.defineProperty(process, 'type', { value: 'renderer', configurable: true })
  for (const name of ['NodeList', 'DOMTokenList'] as const) (window as unknown as Record<string, unknown>)[name] ??= Array
  // Readable envelopes, and a visit of any length.
  Object.assign(REPLAY.privacy, { useCompression: false, minReplayDuration: 0 })
  sdk = startSdk({ dsn: 'https://key@ingest.example.test/1', environment: 'test', tunnel: false })
  vi.spyOn(sdk.getClient()!.getTransport()!, 'send').mockImplementation(async (envelope) => {
    sent.push(JSON.stringify(envelope))
    return { statusCode: 200 }
  })
  handOver(sdk)
})

beforeEach(async () => {
  window.history.replaceState(null, '', '/')
  document.body.innerHTML = `<a href="/s/${TOKEN}">Read it</a><form action="/hook?token=sekret-form"></form><iframe src="https://files.example.test/a.pdf?signature=sekret-frame"></iframe>`
  config.value = { consent: { purposes: ['replay'] }, monitoring: {}, labels: {} }
  useNuxtApp().runWithContext(() => writeStorageChoice(useStorageChoice(), ['replay'], null))
  scope = effectScope()
  scope.run(() => useNuxtApp().runWithContext(() => (plugin as unknown as { setup: () => void }).setup()))
  await vi.waitFor(() => expect(mode()).toBe('buffer'))
  sent.length = 0
})

afterEach(async () => {
  scope.stop()
  await replay()?.stop({ flush: false })
})

describe('a session replay', () => {
  it('sends the page and where the visitor went, with no address a link, a form or the history held a secret in', async () => {
    window.history.pushState(null, '', '/next?token=sekret-query')
    window.history.pushState(null, '', `/next#${TOKEN}`)
    window.history.pushState(null, '', '/next')
    // What the page adds and changes while it is recorded.
    document.querySelector('a')!.setAttribute('href', '/s/x?token=sekret-changed')
    document.body.insertAdjacentHTML('beforeend', '<p><a href="/s/x?token=sekret-added">More</a></p>')
    await settle()
    await fail()
    await vi.waitFor(() => expect(replays().length).toBeGreaterThan(0))
    const all = sent.join('\n')
    expect(all).toContain('/next?token=[Filtered]')
    // The page and its changes are in it, scrubbed.
    for (const kept of ['/s/[Filtered]', '/hook?token=[Filtered]', '/a.pdf?signature=[Filtered]', '/s/x?token=[Filtered]']) expect(all).toContain(kept)
    expect(all).not.toMatch(new RegExp(`sekret|${TOKEN}`))
  })

  it.each(['/account/keep?token=sekret', '/unsubscribe?token=sekret&confirm=sekret', `/report#appeal=${TOKEN}`, `/waitlist#${TOKEN}`])('keeps the page\'s own address without its token: %s', async (path) => {
    await replay()!.stop({ flush: false })
    window.history.replaceState(null, '', path)
    replay()!.startBuffering()
    await fail()
    await vi.waitFor(() => expect(replays().length).toBeGreaterThan(0))
    const all = sent.join('\n')
    // The recorder's own entry for a page, with its size.
    expect(all).toMatch(/href[\\":]+http:\/\/localhost:3000[^"]+\[Filtered\][\\",]+width/)
    expect(all).not.toMatch(new RegExp(`sekret|${TOKEN}`))
  })

  it('stays in the browser while the report form opens and closes, and goes with an error after it', async () => {
    const { addFeedbackWidget } = await import('../../src/runtime/monitoring/sdk/feedback')
    useNuxtApp().runWithContext(addFeedbackWidget)
    sdk.getClient()!.emit('openFeedbackWidget')
    await settle()
    expect([sent, mode()]).toEqual([[], 'buffer'])
    await fail()
    await vi.waitFor(() => expect(mode()).toBe('session'))
    // One an error already sent goes on as it was.
    sent.length = 0
    sdk.getClient()!.emit('openFeedbackWidget')
    await settle()
    expect(mode()).toBe('session')
  })

  it('stops when another tab withdraws, and sends nothing for an error', async () => {
    const other = new BroadcastChannel(STORAGE_CHOICE_STATE)
    other.postMessage('preferences@visitor')
    await vi.waitFor(() => expect(mode()).toBeUndefined())
    // The rest of the choice stays, and whose it is.
    expect(useNuxtApp().runWithContext(() => useStorageChoice().value)).toBe('none@visitor')
    // Another tab that allows more turns nothing on here.
    other.postMessage('preferences,replay@visitor')
    await settle()
    expect(mode()).toBeUndefined()
    await fail()
    expect(replays()).toEqual([])
    other.close()
  })

  it('asks the browser\'s own choice before it sends, should no word of another tab have come', async () => {
    document.cookie = 'backend.storage=none%40visitor; Path=/'
    await fail()
    expect(replays()).toEqual([])
    expect(mode()).toBe('buffer')
  })
})
