// Every file of the house mark, written from its one drawing
// (`website/shared/mark.ts`), so a change to the mark is one edit and one run
// of `pnpm icons:generate`:
//
//   website/public/logo{,-dark,-light,-mono}.svg
//       the mark by the reader's scheme, in each scheme, and in one colour
//   website/public/favicon.svg, devtools-client-app/public/icon.svg
//       the mark for a tab strip, by the reader's scheme, plain: its
//       edges land on whole pixels at 16 and 32
//   website/public/*.png, favicon.ico
//       on the dark screens' ground, since a raster cannot follow a scheme:
//       the manifest's `purpose: "any"` entries (transparent corners), its
//       `maskable` one (the mark in the central 80 % of a full-bleed
//       ground), the 180 px touch icon (opaque: iOS masks its own corners),
//       and an ICO of 16 / 32 / 48 px PNG images
//   .github/registry/nuxt-backend.svg, .github/assets/hero-{dark,light}.svg
//       the nuxt/modules icon, and the mark on the README's two plates
//
// Deterministic: sharp writes no timestamps and the ICO container is assembled
// by hand, so running this twice leaves `git status` unchanged.
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import sharp from 'sharp'
import { MARK_COLORS, MARK_SIZE, markDrawing, markFlat } from '../website/shared/mark.ts'

const root = fileURLToPath(new URL('..', import.meta.url))
/** Under a picture that cannot follow the reader's scheme: a dark screen's green, between `--lcd-ground` and `--lcd-foot` (website/assets/css/tokens.css). */
const GROUND = '#111a14'

function write(file, data) {
  // fallow-ignore-next-line security-sinks -- every `file` is a fixed path named below, inside the repository; verified 2026-12-25
  writeFileSync(join(root, file), data)
  console.log(`${file.padEnd(58)} ${String(data.length).padStart(6)} B`)
}

// ── The drawings ──

const svg = (body, note, { size = 64, name = 'aria-labelledby="nb-title"', title = '\n  <title id="nb-title">Nuxt backend</title>' } = {}) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${MARK_SIZE} ${MARK_SIZE}" width="${size}" height="${size}" role="img" ${name}>${title}
  <!-- ${note} Written by scripts/generate-icons.mjs from website/shared/mark.ts. -->
${body}
</svg>
`
const inScheme = scheme => `  ${markDrawing(scheme)}`

/** The mark by the reader's scheme: its green is a class, and the scheme picks it. */
const byScheme = `  <style>.lit { fill: ${MARK_COLORS.light.lit} } @media (prefers-color-scheme: dark) { .lit { fill: ${MARK_COLORS.dark.lit} } }</style>
  ${markFlat('class="lit"')}`

/** The mark on a rounded ground of its own, `share` of its width. */
const onGround = (drawing, share) => {
  const edge = Number((MARK_SIZE * (1 - share) / 2).toFixed(2))
  return `  <rect width="${MARK_SIZE}" height="${MARK_SIZE}" rx="${MARK_SIZE / 4}" fill="${GROUND}"/><g transform="translate(${edge} ${edge}) scale(${share})">${drawing}</g>`
}

const favicon = svg(byScheme, 'The mark for a tab strip, with no halo and no scan lines.', { size: MARK_SIZE })

const drawings = {
  'website/public/logo.svg': svg(byScheme, 'The mark, a chest lit as a screen, by the reader\'s colour scheme; logo-light.svg and logo-dark.svg are one scheme each, with the halo and the scan lines.'),
  'website/public/logo-dark.svg': svg(inScheme('dark'), 'The mark, a chest lit as a screen, for a dark ground.'),
  'website/public/logo-light.svg': svg(inScheme('light'), 'The mark, a chest lit as a screen, for a light ground.'),
  'website/public/logo-mono.svg': svg(`  ${markFlat('fill="currentColor"')}`, 'The mark in one colour, the text\'s.'),
  'website/public/favicon.svg': favicon,
  'devtools-client-app/public/icon.svg': favicon,
  '.github/registry/nuxt-backend.svg': svg(onGround(markDrawing('dark'), 0.8), 'The nuxt/modules registry icon: the mark on a dark ground, which reads on a light page and a dark one alike.', { size: 256, name: 'aria-label="nuxt-backend"', title: '' }),
}
for (const [file, data] of Object.entries(drawings)) write(file, data)

for (const scheme of ['dark', 'light']) {
  const file = `.github/assets/hero-${scheme}.svg`
  // fallow-ignore-next-line security-sinks -- one of the README's two heroes, at a fixed path; verified 2026-12-25
  const hero = readFileSync(join(root, file), 'utf-8')
  const place = /(<g id="mark"[^>]*>)[\s\S]*?(<\/g><!-- \/mark -->)/
  if (!place.test(hero)) throw new Error(`generate-icons: ${file} has no <g id="mark">…</g><!-- /mark --> to draw in.`)
  write(file, hero.replace(place, (_, open, close) => `${open}${markDrawing(scheme)}${close}`))
}

// ── The rasters ──

const png = { compressionLevel: 9, adaptiveFiltering: true, palette: false }

/** The mark on its ground at `size` px, as an SVG of that size, so librsvg renders it 1:1. Below 48 it fills the ground, to stay on whole pixels, and is plain. */
const markAt = size => Buffer.from(svg(size < 48 ? onGround(markFlat(`fill="${MARK_COLORS.dark.lit}"`), 1) : onGround(markDrawing('dark'), 0.8), '', { size }))
const renderMark = size => sharp(markAt(size)).png(png).toBuffer()

/** The mark on a ground that runs to every edge. */
async function renderFull(size, share) {
  const inner = Math.round(size * share)
  const offset = Math.round((size - inner) / 2)
  const mark = svg(inScheme('dark'), '', { size: inner })
  return sharp({ create: { width: size, height: size, channels: 3, background: GROUND } })
    .composite([{ input: Buffer.from(mark), left: offset, top: offset }])
    .png(png)
    .toBuffer()
}

/** An ICO container: ICONDIR header, one ICONDIRENTRY per image, then the PNG payloads. */
function ico(entries) {
  const header = Buffer.alloc(6)
  header.writeUInt16LE(0, 0) // reserved
  header.writeUInt16LE(1, 2) // type 1: icon
  header.writeUInt16LE(entries.length, 4)

  let offset = header.length + 16 * entries.length
  const directory = entries.map(({ size, data }) => {
    const entry = Buffer.alloc(16)
    entry.writeUInt8(size >= 256 ? 0 : size, 0) // width (0 means 256)
    entry.writeUInt8(size >= 256 ? 0 : size, 1) // height
    entry.writeUInt8(0, 2) // colour count: no palette
    entry.writeUInt8(0, 3) // reserved
    entry.writeUInt16LE(1, 4) // colour planes
    entry.writeUInt16LE(32, 6) // bits per pixel
    entry.writeUInt32LE(data.length, 8)
    entry.writeUInt32LE(offset, 12)
    offset += data.length
    return entry
  })

  return Buffer.concat([header, ...directory, ...entries.map(e => e.data)])
}

const rasters = {
  'favicon-96x96.png': renderMark(96),
  'web-app-manifest-192x192.png': renderMark(192),
  'web-app-manifest-512x512.png': renderMark(512),
  'web-app-manifest-512x512-maskable.png': renderFull(512, 0.8),
  'apple-touch-icon.png': renderFull(180, 1),
  'favicon.ico': Promise.all([16, 32, 48].map(async size => ({ size, data: await renderMark(size) }))).then(ico),
}
for (const [file, data] of Object.entries(rasters)) write(`website/public/${file}`, await data)
