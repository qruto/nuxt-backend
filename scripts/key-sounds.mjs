// The sounds of the site's keys, `website/public/sounds/keys.mp3`, cut from
// the recordings of the button-sounds package (MIT, Josh W. Comeau) by the
// table in `website/shared/key-sounds.ts`. Run it again when that table
// changes, on an unpacked copy of the package; it needs ffmpeg:
//
//   npm pack button-sounds@1.0.2 && tar xzf button-sounds-1.0.2.tgz
//   node scripts/key-sounds.mjs package
//
// A recording there is 48 kHz and holds its takes a second apart from the
// first second on: 200 ms of the key going down, then 800 ms of it coming up.
// Here every take opens on its attack, a tenth of a second long, and the
// takes of one sound come out as loud as those of any other but a link's, a key
// coming up a little quieter than one going down.
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { KEY_SOUNDS, SLOT, TAKES, takeAt } from '../website/shared/key-sounds.ts'

const RATE = 48_000
const PEAK = { down: 0.5, up: 0.35 }
/** A link is softer than a key: it has no body, and there are many of them. */
const SOFTER = { link: 0.6 }
const FROM = { down: [0, 0.19], up: [0.2, 0.6] }

const source = process.argv[2]
if (!source) throw new Error('Name the folder of an unpacked button-sounds package: node scripts/key-sounds.mjs <folder>')
const out = fileURLToPath(new URL('../website/public/sounds/keys.mp3', import.meta.url))

const RAW = ['-f', 'f32le', '-ac', '1', '-ar', String(RATE)]
const loudest = samples => samples.reduce((most, sample) => Math.max(most, Math.abs(sample)), 0)

function recording(name) {
  const raw = execFileSync('ffmpeg', ['-v', 'error', '-i', join(source, 'assets', `${name}.mp3`), ...RAW, '-'], { maxBuffer: 1 << 26 })
  return new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length))
}

/** A take from its attack on, eased in over a millisecond and out over its last fifth. */
function cut(samples) {
  const attack = samples.findIndex(sample => Math.abs(sample) > loudest(samples) * 0.06)
  const length = SLOT.played * RATE
  const start = Math.max(0, attack - RATE / 1000)
  return Float32Array.from({ length }, (_, i) => (samples[start + i] ?? 0) * Math.min(1, i / (RATE / 1000), (length - i) / (length / 5)))
}

const sprite = new Float32Array(Object.keys(KEY_SOUNDS).length * TAKES * 2 * SLOT.length * RATE)
for (const [sound, name] of Object.entries(KEY_SOUNDS)) {
  const samples = recording(name)
  for (const way of ['down', 'up']) {
    const [from, to] = FROM[way]
    const takes = Array.from({ length: TAKES }, (_, take) => cut(samples.subarray((take + 1 + from) * RATE, (take + 1 + to) * RATE)))
    const gain = PEAK[way] * (SOFTER[sound] ?? 1) / (takes.reduce((sum, take) => sum + loudest(take), 0) / TAKES)
    takes.forEach((take, i) => sprite.set(take.map(sample => Math.max(-1, Math.min(1, sample * gain))), Math.round(takeAt(sound, i, way) * RATE)))
  }
}

mkdirSync(join(out, '..'), { recursive: true })
execFileSync('ffmpeg', ['-v', 'error', '-y', ...RAW, '-i', '-', '-codec:a', 'libmp3lame', '-q:a', '5', '-map_metadata', '-1', out], { input: Buffer.from(sprite.buffer) })
copyFileSync(join(source, 'LICENSE'), join(out, '..', 'LICENSE.txt'))
