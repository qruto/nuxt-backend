// WHAT THE SITE'S CONTROLS SOUND LIKE. Recordings by Josh W. Comeau
// (https://buttons.joshwcomeau.com, MIT: public/sounds/LICENSE.txt), cut into
// one small file by scripts/key-sounds.mjs and played by
// plugins/key-sounds.client.ts. Each kind of control has the sound of a real
// thing that does the same: the three keys of one shortwave radio, the pickup
// switch of a guitar (brighter on than off), the selector between two
// computers, the knob of a keyboard pushed in, the latch of a camera. A link
// has no body to press, so it is a keyboard touched gently.
//
// The rule is the one of design.md §10, Sound: what a reader can press makes
// a sound. A field holds something, so it is silent, and so is a copy button
// under its tick.

/** Each sound and the recording it is cut from, in the file's order. */
export const KEY_SOUNDS = {
  key: 'raddy-medium',
  small: 'raddy-high',
  main: 'raddy-low',
  on: 'guitar-toggle-on',
  off: 'guitar-toggle-off',
  choice: 'kvm-switch',
  pick: 'hi75-knob',
  open: 'camera-latch',
  link: 'uhk-soft',
} as const

export type KeySound = keyof typeof KEY_SOUNDS

/** Everything a reader can press, the shade around an open panel included: a press on it closes the panel. */
const PRESSED = '[data-slot="overlay"], a[href], button, summary, .k, [role="switch"], [role="tab"], [role="radio"], [role="option"], [role^="menuitem"], [type="radio"], label:has([type="radio"], [role="switch"])'

/** Which of them makes which sound, the first that matches; a `switch` is `on` or `off` by where it goes. */
const PARTS: [selector: string, sound: Exclude<KeySound, 'on' | 'off'> | 'switch'][] = [
  ['[role="switch"], label:has([role="switch"])', 'switch'],
  ['[role="option"], [role^="menuitem"]', 'pick'],
  ['[role="tab"], [role="radio"], [type="radio"], label:has([type="radio"]), [aria-pressed]', 'choice'],
  ['[aria-expanded], [aria-haspopup], summary, [data-slot="overlay"]', 'open'],
  ['.k-xs, [aria-label^="Copy"]', 'small'],
  ['.k-go', 'main'],
  ['.k:not(.k-flat)', 'key'],
  ['*', 'link'],
]

/** The part under `target` that is pressed, and the sound it makes; nothing for one that cannot be. */
export function soundingPart(target: EventTarget | null): { part: Element, sound: KeySound } | undefined {
  const part = target instanceof Element && target.closest(PRESSED)
  if (!part || part.matches(':disabled, [aria-disabled="true"], :has(:disabled, [class*="copy-check"])')) return
  const sound = PARTS.find(([selector]) => part.matches(selector))![1]
  if (sound !== 'switch') return { part, sound }
  const flip = part.matches('[role="switch"]') ? part : part.querySelector('[role="switch"]')!
  const on = flip instanceof HTMLInputElement ? flip.checked : flip.getAttribute('aria-checked') === 'true'
  return { part, sound: on ? 'off' : 'on' }
}

// ── The file ──

/** How many recordings a sound has, so none is heard twice in a row. */
export const TAKES = 4

/** Seconds: a take's place in the file, the silence it opens with, and how much of it is played. */
export const SLOT = { length: 0.16, lead: 0.02, played: 0.1 } as const

/** Where a take starts in the file, in seconds: a key going down, or coming back up. */
export function takeAt(sound: KeySound, take: number, way: 'down' | 'up') {
  const first = Object.keys(KEY_SOUNDS).indexOf(sound) * TAKES * 2
  return (first + take * 2 + (way === 'up' ? 1 : 0)) * SLOT.length + SLOT.lead
}
