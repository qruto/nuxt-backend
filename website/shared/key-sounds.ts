// WHAT THE SITE'S KEYS SOUND LIKE. Recordings by Josh W. Comeau
// (https://buttons.joshwcomeau.com, MIT: public/sounds/LICENSE.txt), cut into
// one small file by scripts/key-sounds.mjs and played by
// plugins/key-sounds.client.ts. The keys are the three keys of one shortwave
// radio, so a page of them sounds like one device, and the switches are the
// pickup switch of a guitar, which rings brighter on than off.
//
// The rule is the one of design.md §5: what goes down under a finger makes a
// sound. Lettering leads somewhere, and a field holds something, so a link in
// a text, a place in the header and a search field stay silent.

/** Each sound and the recording it is cut from, in the file's order. */
export const KEY_SOUNDS = { key: 'raddy-medium', small: 'raddy-high', main: 'raddy-low', on: 'guitar-toggle-on', off: 'guitar-toggle-off' } as const

export type KeySound = keyof typeof KEY_SOUNDS

/** Which part makes which sound, the first that matches; a `switch` is `on` or `off` by where it goes. */
const PARTS: [selector: string, sound: 'key' | 'small' | 'main' | 'switch'][] = [
  ['[role="switch"], label:has([role="switch"])', 'switch'],
  ['.k-xs, [role="tab"], label:has([type="radio"]), button[aria-label^="Copy"]', 'small'],
  ['.k-go', 'main'],
  ['.k:not(.k-flat)', 'key'],
]

/** The part under `target` that goes down, and the sound it makes; nothing for one that cannot be pressed. */
export function soundingPart(target: EventTarget | null): { part: Element, sound: KeySound } | undefined {
  if (!(target instanceof Element)) return
  for (const [selector, sound] of PARTS) {
    const part = target.closest(selector)
    if (!part) continue
    if (part.matches(':disabled, [aria-disabled="true"], :has(:disabled)')) return
    if (sound !== 'switch') return { part, sound }
    const flip = part.matches('[role="switch"]') ? part : part.querySelector('[role="switch"]')!
    const on = flip instanceof HTMLInputElement ? flip.checked : flip.getAttribute('aria-checked') === 'true'
    return { part, sound: on ? 'off' : 'on' }
  }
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
