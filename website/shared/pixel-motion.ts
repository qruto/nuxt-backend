import { CAPABILITY_ICONS } from './pixels'

/**
 * How each capability's icon moves, frame by frame, each in its own way: the
 * lock opens, the clock's hand goes round, the card slides through, the flag
 * waves. A module of its own, so a page loads it when the first icon plays
 * (components/home/Capabilities.vue). test/docs/homepage.test.ts holds every
 * frame to a full grid.
 */
type Icon = readonly string[]
const SIZE = 9
const { auth, data, jobs, billing, email, notifications, protection, monitoring, flags, hosting } = CAPABILITY_ICONS as Record<string, Icon>

/** The icon with some rows drawn anew. */
const redraw = (icon: Icon, rows: Record<number, string>): Icon => icon.map((row, y) => rows[y] ?? row)
/** A row moved sideways by `by` dots, dark where it left. */
const slide = (row: string, by: number) => by < 0 ? row.slice(-by).padEnd(SIZE, '.') : row.slice(0, SIZE - by).padStart(SIZE, '.')
/** An icon drawn dot by dot. */
const plot = (lit: (x: number, y: number) => boolean): Icon => Array.from({ length: SIZE }, (_, y) => Array.from({ length: SIZE }, (_, x) => lit(x, y) ? '#' : '.').join(''))

/** A hand of the clock, from the middle towards a side. */
const hand = (dx: number, dy: number) => plot((x, y) => (jobs![y]![x] === '#' && Math.hypot(x - 4, y - 4) > 3.4) || [0, 1, 2, 3].some(step => x === 4 + dx * step && y === 4 + dy * step))
/** The bell leaning by `by`, its clapper the other way. */
const swing = (by: number) => notifications!.map((row, y) => y < 3 ? slide(row, by) : y === 8 ? slide(row, -2 * by) : row)
const trace = (by: number) => monitoring!.map(row => row.slice(by) + row.slice(0, by))
const wave = (phase: number) => plot((x, y) => (flags![y - (x > 1 ? Math.round(Math.sin(x * 0.9 + phase)) : 0)] ?? '')[x] === '#')
const bars = (...heights: number[]) => plot((x, y) => y === 8 || (x % 3 !== 0 && y > 6 - heights[Math.floor(x / 3)]!))
const spark = (reach: number, corners: boolean) => plot((x, y) => Math.abs(x - 4) + Math.abs(y - 4) < reach || (corners && Math.abs(x - 4) === 4 && Math.abs(y - 4) === 4))
/** The two servers with their lamps at `first` and `second`. */
const lamps = (first: number, second: number) => [first, second].reduce<Icon>((icon, at, index) => redraw(icon, { [index ? 5 : 1]: `#${'.'.repeat(at)}#${'.'.repeat(6 - at)}#` }), hosting!)

const open = redraw(auth!, { 2: '.#.......' })
const wider = redraw(open, { 1: '.#.......' })
const flap = redraw(email!, { 2: '#.......#', 3: '#.......#', 4: '#.......#', 5: '#.......#' })
const letter = redraw(flap, { 0: '....#....', 1: '.###.###.', 2: '#..###..#', 3: '#..###..#' })
const half = redraw(protection!, { 1: '#####...#', 2: '#####...#', 3: '#####...#' })
const top = redraw(protection!, { 1: '#########', 2: '#########', 3: '#########' })

/** The frames an icon goes through, by capability. It rests on its own drawing after the last. */
export const CAPABILITY_MOTION: Readonly<Record<string, readonly Icon[]>> = {
  auth: [open, wider, wider, wider, open],
  data: [redraw(data!, { 1: '#########' }), redraw(data!, { 3: '#########', 4: '#########' }), redraw(data!, { 6: '#########', 7: '#########' }), data!],
  jobs: [hand(1, 0), hand(1, 1), hand(0, 1), hand(-1, 1), hand(-1, 0), hand(-1, -1), hand(0, -1)],
  billing: [2, 5, 9, -7, -4, -2].map(by => billing!.map(row => slide(row, by))),
  email: [flap, letter, letter, letter, flap],
  notifications: [1, 0, -1, 0, 1, 0, -1].map(swing),
  ai: [spark(3, false), spark(1, true), spark(3, true), spark(4, false)],
  protection: [half, top, redraw(top, { 5: '#########', 6: '.#######.', 7: '..#####..' }), redraw(top, { 5: '#########', 6: '.#######.', 7: '..#####..' })],
  monitoring: [2, 4, 6, 8, 1, 3, 5, 7].map(trace),
  flags: [0, 1.6, 3.2, 4.8, 6.4].map(wave),
  analytics: [bars(0, 0, 0), bars(1, 2, 2), bars(2, 3, 4), bars(2, 5, 6)],
  hosting: [lamps(2, 5), lamps(3, 4), lamps(4, 3), lamps(5, 2), lamps(4, 1), lamps(2, 1)],
}
