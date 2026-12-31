/**
 * The house mark, drawn once: a chest with the whole backend in it, lit in the
 * green of the site's screens, its edges in their pixels and its lock left
 * empty. As a file, from 24 pixels up, it carries their scan lines and a faint
 * halo; it has no ground of its own, so each scheme has its own green. On a
 * page components/Mark.vue sets the shape on a small screen, which has both.
 * utils/og-plate.ts draws it on a social card; `pnpm icons:generate` writes every file of it
 * (scripts/generate-icons.mjs), and test/docs/plates.test.ts holds the files
 * to this one.
 */

type Scheme = 'light' | 'dark'

/** The mark's square. Every edge is on a whole unit, so on a pixel at 16, 32 and 48. */
export const MARK_SIZE = 16

/** The chest: the lid and the base, with the empty lock between them. Every corner is cut in equal steps, a unit each way. */
export const MARK_SHAPE = 'M4 2H12V3H13V4H14V5H15V7H10V6H6V7H1V5H2V4H3V3H4zM1 8H6V10H10V8H15V13H14V14H2V13H1z'

/** How far the halo spreads, in the mark's units. */
const MARK_HALO_BLUR = 0.7

/** The scan lines: a lit one and a darker one in every half unit, which is a pixel at 32. */
const MARK_SCAN = 0.5

/** The mark's green by scheme, its scan lines' and its halo's: by day a brighter one, or it would read as a dirty shadow. */
export const MARK_COLORS = {
  light: { lit: '#00a84e', scan: '#009244', halo: '#2fe07f', glow: 0.4 },
  dark: { lit: '#4bf583', scan: '#3ad06c', halo: '#4ade80', glow: 0.55 },
} as const satisfies Record<Scheme, { lit: string, scan: string, halo: string, glow: number }>

/** The mark with no halo and no scan lines, which below 24 pixels only blur the edges. */
export function markFlat(fill: string): string {
  return `<path ${fill} d="${MARK_SHAPE}"/>`
}

/** The mark as a screen lights it, in one scheme's colours: what goes inside an `<svg viewBox="0 0 16 16">`. */
export function markDrawing(scheme: Scheme): string {
  const { lit, scan, halo, glow } = MARK_COLORS[scheme]
  return `<filter id="mark-halo" x="-4" y="-4" width="24" height="24" filterUnits="userSpaceOnUse" color-interpolation-filters="sRGB"><feGaussianBlur stdDeviation="${MARK_HALO_BLUR}"/></filter>`
    + `<linearGradient id="mark-scan" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="0" y2="${MARK_SCAN}" spreadMethod="repeat"><stop offset="0.5" stop-color="${lit}"/><stop offset="0.5" stop-color="${scan}"/></linearGradient>`
    + `<g filter="url(#mark-halo)" opacity="${glow}">${markFlat(`fill="${halo}"`)}</g>${markFlat('fill="url(#mark-scan)"')}`
}
