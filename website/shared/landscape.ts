/** The picture the credits instrument draws (components/home/instrument/Billing.vue), in dots. */
const WIDTH = 54
const HEIGHT = 20

/** Where the sun stands, and how the two ridges run, by picture. */
const VIEWS = [
  { sun: [14, 5], far: [0.19, 1.1], near: [0.13, 4.2] },
  { sun: [25, 6], far: [0.23, 3.6], near: [0.11, 0.4] },
  { sun: [27, 5], far: [0.16, 5.2], near: [0.17, 2.3] },
] as const

/**
 * A landscape at dawn, one of three by `seed`: a sun, a far ridge in half
 * tone, a near one solid, and a lake with the light on it.
 */
export function landscape(seed: number): string[] {
  const { sun, far, near } = VIEWS[seed % VIEWS.length]!
  const ridge = ([pace, from]: readonly [number, number], x: number, base: number, height: number) =>
    base - height * Math.abs(Math.sin(x * pace + from)) - Math.abs(Math.sin(x * pace * 2.7 + from)) * 1.6
  const shore = HEIGHT - 5
  const lit = (x: number, y: number) => {
    if (y >= shore) {
      // The lake: short strokes, brighter under the sun.
      const under = Math.abs(x - sun[0]) < 5 - (y - shore) * 0.6
      return y > shore && (under ? (x + y) % 5 < 4 : (x * 3 + y * 7) % 11 < 3)
    }
    if (y >= ridge(near, x, shore, 6.5)) return true
    if (y >= ridge(far, x, shore, 11)) return (x + y) % 2 === 0
    if (Math.hypot(x - sun[0], y - sun[1]) < 4.3) return true
    return (x * 7 + y * 13 + seed) % 61 === 0
  }
  return Array.from({ length: HEIGHT }, (_, y) => Array.from({ length: WIDTH }, (_, x) => lit(x, y) ? '#' : '.').join(''))
}
