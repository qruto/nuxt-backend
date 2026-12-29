import { useLocalStorage } from '@vueuse/core'
import { SLOT, takeAt, TAKES, type KeySound } from '~~/shared/key-sounds'

/** Quiet: a key is heard at the desk it is pressed at. */
const VOLUME = 0.35

let sounds: Promise<{ buffer: AudioBuffer, shift: number } | undefined> | undefined
let device: { context: AudioContext, output: GainNode } | undefined
let last = -1

async function read() {
  const response = await fetch('/sounds/keys.mp3')
  if (!response.ok) return
  const buffer = await new OfflineAudioContext(1, 1, 48_000).decodeAudioData(await response.arrayBuffer())
  // Browsers disagree on the silence an MP3 opens with, so the first attack says where the file starts.
  const attack = buffer.getChannelData(0).findIndex(sample => Math.abs(sample) > 0.02) / buffer.sampleRate
  return { buffer, shift: attack - 0.001 - SLOT.lead }
}

/** Read the file, once, when a reader reaches for a key: a page nobody presses anything on never loads it. */
function load() {
  return sounds ??= read().catch(() => undefined)
}

/** Opened by the first press, since a browser lets a page sound only after one. */
function open() {
  const context = new AudioContext({ latencyHint: 'interactive' })
  const output = new GainNode(context, { gain: VOLUME })
  output.connect(context.destination)
  document.addEventListener('visibilitychange', () => document.hidden && context.suspend())
  return { context, output }
}

/**
 * One take of a sound, never the last one again and never at quite the same
 * pitch. `after` is a delay in seconds, `volume` a share of the usual one. A
 * sound that is not ready within `patience` milliseconds of its press is
 * left out: a late click is worse than none.
 */
async function play(sound: KeySound, way: 'down' | 'up', { after = 0, volume = 1, patience = 90 } = {}) {
  const asked = performance.now()
  const { context, output } = device ??= open()
  if (context.state !== 'running') await context.resume()
  const ready = await load()
  if (!ready || performance.now() - asked > patience) return
  last = (last + 1 + Math.floor(Math.random() * (TAKES - 1))) % TAKES
  const source = new AudioBufferSourceNode(context, { buffer: ready.buffer, playbackRate: 0.97 + Math.random() * 0.06 })
  source.connect(new GainNode(context, { gain: volume })).connect(output)
  source.start(context.currentTime + after, takeAt(sound, last, way) + ready.shift, SLOT.played)
}

/**
 * The sounds of the site's keys (shared/key-sounds.ts): `on`, the reader's
 * choice, kept in localStorage and followed by their other tabs, and the
 * player. plugins/key-sounds.client.ts plays them; SoundSwitch.vue is the
 * switch.
 */
export function useKeySounds() {
  const on = useLocalStorage('nuxt-backend-sound', true, { initOnMounted: true })
  return { on, load, play }
}
