import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { hexToOklch, inGamut, SIGNALS, srgbPairs, tier, tierLch, tokensCss } from '../../scripts/wide-gamut.mjs'

// The shipped stylesheets are data, not code: nothing imports them at test
// time, so the contract is checked on the files themselves.
const runtimeDir = fileURLToPath(new URL('../../src/runtime/', import.meta.url))
const stylesheets = (readdirSync(runtimeDir, { recursive: true }) as string[])
  .filter(name => name.endsWith('.css'))
  .map(name => [name.replaceAll('\\', '/'), readFileSync(join(runtimeDir, name), 'utf-8')] as const)
const tokens = readFileSync(join(runtimeDir, 'core/components/tokens.css'), 'utf-8')
const shared = readFileSync(join(runtimeDir, 'core/components/shared.css'), 'utf-8')
const site = readFileSync(fileURLToPath(new URL('../../website/app.css', import.meta.url)), 'utf-8')

/**
 * Every `--bk-*` default declared in tokens.css's first block, by name: the
 * sRGB values every browser reads, before the wide-gamut tiers. Anchored to a
 * declaration line so the prose in the comment block (which quotes
 * `--bk-accent: var(--ok)`) is not read as one.
 */
const firstBlock = tokens.replace(/\/\*[\s\S]*?\*\//g, '').split('}')[0]!
const defaults = Object.fromEntries(
  [...firstBlock.matchAll(/^\s*(--bk-[\w-]+):([^;\n]+);/gm)].map(match => [match[1]!, match[2]!.trim()]),
)
const LIGHT_DARK_PAIR = /^light-dark\((#[0-9a-f]{6}), (#[0-9a-f]{6})\)$/
const SIGNAL_TOKENS = ['--bk-accent', '--bk-on-accent', '--bk-ok', '--bk-warn', '--bk-error']

describe('component tokens', () => {
  it('no longer carries the old brand green anywhere in the shipped CSS', () => {
    for (const [name, css] of stylesheets) {
      expect(css, name).not.toMatch(/#00dc82|#04101f/i)
    }
  })

  it('declares every fixed colour default as a light-dark() pair', () => {
    for (const token of SIGNAL_TOKENS) {
      expect(defaults[token], token).toMatch(LIGHT_DARK_PAIR)
    }
    // A lone hex anywhere else would force one theme's colour onto the other.
    for (const [token, value] of Object.entries(defaults)) {
      if (/#[0-9a-f]{3,8}\b/i.test(value)) expect(value, token).toMatch(LIGHT_DARK_PAIR)
    }
  })

  it('speaks the three-signal vocabulary: the accent is the ok green', () => {
    expect(defaults['--bk-accent']).toBe(defaults['--bk-ok'])
    expect(defaults['--bk-accent']).toBe('light-dark(#006f31, #4ade80)')
    expect(defaults['--bk-on-accent']).toBe('light-dark(#ffffff, #052912)')
    expect(defaults['--bk-warn']).toBe('light-dark(#a73f00, #facc15)')
    expect(defaults['--bk-error']).toBe('light-dark(#be0013, #f87171)')
  })

  it('shares its lit signals and its light hues with the website', () => {
    // The site draws on its own light grounds, with inks of its own
    // (website/app.css maps every --bk-* token onto them).
    const inks = [...site.matchAll(/--color-(?:green|amber|red)-500:\s*(#[0-9a-f]{6})/g)].map(([, hex]) => hexToOklch(hex!)[2]!)
    expect(inks).toHaveLength(3)
    for (const [index, token] of ['--bk-accent', '--bk-warn', '--bk-error'].entries()) {
      const [, light, dark] = defaults[token]!.match(LIGHT_DARK_PAIR)!
      expect(Math.abs(hexToOklch(light!)[2]! - inks[index]!), `${token} light hue`).toBeLessThan(1.5)
      expect(site, `${token} dark`).toMatch(new RegExp(`--color-[a-z]+-400:\\s*${dark}\\b`))
    }
  })

  // Each screen: how it reads a channel, and what a channel weighs in luminance.
  const gamma = (value: number) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4)
  const rec2020 = (value: number) => (value < 0.08124 ? value / 4.5 : ((value + 0.0992968) / 1.0992968) ** (1 / 0.45))
  it.each([
    ['sRGB', gamma, [0.2126, 0.7152, 0.0722]],
    ['display-p3', gamma, [0.229, 0.6917, 0.0793]],
    ['rec2020', rec2020, [0.2627, 0.678, 0.0593]],
  ] as const)('keeps each light signal readable where the components put it, on a %s screen: on the page, and on a tint of itself', (gamut, linear, weights) => {
    const channels = (hex: string) => [1, 3, 5].map(at => Number.parseInt(hex.slice(at, at + 2), 16) / 255)
    const luminance = (rgb: number[]) => rgb.reduce((sum, value, at) => sum + linear(value) * weights[at]!, 0)
    const page = channels('#f4f4f5')
    for (const token of ['--bk-accent', '--bk-warn', '--bk-error']) {
      const hex = defaults[token]!.match(LIGHT_DARK_PAIR)![1]!
      const signal = gamut === 'sRGB' ? channels(hex) : tier(hex, gamut).match(/[\d.]+/g)!.slice(-3).map(Number)
      const tint = signal.map((value, at) => value * 0.15 + page[at]! * 0.85)
      expect((luminance(tint) + 0.05) / (luminance(signal) + 0.05), `${token} on its 15% tint over a light grey page`).toBeGreaterThanOrEqual(4.5)
      // White text on the filled button.
      expect(1.05 / (luminance(signal) + 0.05), `white on ${token}`).toBeGreaterThanOrEqual(4.5)
    }
  })

  it('raises each signal to a wide gamut: what scripts/wide-gamut.mjs writes (pnpm generate)', () => {
    expect(tokens).toBe(tokensCss(tokens))
    expect(tokens).toContain('@media (color-gamut: p3)')
    expect(tokens).toContain('@media (color-gamut: rec2020)')
  })

  it.each(SIGNALS.flatMap(name => (['display-p3', 'rec2020'] as const).map(gamut => [name, gamut] as const)))('%s in %s keeps its lightness, hue and contrast, and stays in gamut', (name, gamut) => {
    const block = tokens.slice(tokens.indexOf(`@supports (color: color(${gamut}`))
    const declared = block.match(new RegExp(`${name}: light-dark\\((color\\(${gamut} [^)]+\\)), (color\\(${gamut} [^)]+\\))\\);`))
    expect(declared, `${name} has a ${gamut} tier`).not.toBeNull()
    srgbPairs(tokens)[name]!.forEach((hex, index) => {
      const [L, C, h] = hexToOklch(hex)
      const channels = declared![index + 1]!.match(/[\d.]+/g)!.slice(-3).map(Number)
      for (const channel of channels) expect(channel).toBeGreaterThanOrEqual(0)
      for (const channel of channels) expect(channel).toBeLessThanOrEqual(1)
      // The same lightness and hue, more vivid than sRGB, at a luminance
      // within a tenth of it: the contrast measured on the sRGB pair holds.
      const vivid = tierLch(hex, gamut)
      expect(vivid[0]).toBeCloseTo(L, 6)
      expect(vivid[2]).toBeCloseTo(h, 6)
      expect(vivid[1]).toBeGreaterThan(C)
      expect(Math.abs(inGamut(vivid, gamut).luminance / inGamut([L, C, h], gamut).luminance - 1)).toBeLessThan(0.1)
    })
  })

  it('leaves color-scheme to the app', () => {
    // `light-dark()` follows the scheme the app declares; a component that
    // set its own would override the host page's choice. Comments are
    // stripped first — tokens.css explains the rule in one.
    for (const [name, css] of stylesheets) {
      expect(css.replace(/\/\*[\s\S]*?\*\//g, ''), name).not.toMatch(/color-scheme\s*:/)
    }
  })

  it('declares the layer order first: the token defaults below everything, Tailwind\'s theme and reset and an app\'s reset below the package\'s rules', () => {
    const rules = tokens.replace(/\/\*[\s\S]*?\*\//g, '').trim().split('\n').filter(Boolean)
    expect(rules[0]).toBe('@layer nuxt-backend-tokens, theme, base, reset, nuxt-backend;')
  })

  it('keeps every token default in the first layer declared, so a token an app sets in any layer wins, its own theme, base or reset included', () => {
    const css = tokens.replace(/\/\*[\s\S]*?\*\//g, '')
    const order = css.match(/^@layer ([^;{]+);/m)![1]!.split(',').map(name => name.trim())
    expect(order[0]).toBe('nuxt-backend-tokens')
    // Every declaration of a --bk-* default sits inside that layer's blocks.
    const outside = css.replace(/@layer nuxt-backend-tokens \{[\s\S]*?\n\}/g, '')
    expect(outside).not.toMatch(/--bk-[\w-]+\s*:/)
    expect(outside).not.toMatch(/--lightningcss-light\s*:/)
  })

  it('puts every rule of every stylesheet in @layer nuxt-backend, so any app rule outside a layer wins', () => {
    // tokens.css adds one block below every layer: the light default a
    // production build's rewritten light-dark() needs. shared.css adds the
    // face rules there, so an app's heading face in any layer wins over them,
    // and keeps its defaults in a layer inside the package's, below each component's own rules.
    for (const [name, css] of stylesheets) {
      const top = css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/@layer nuxt-backend-tokens, theme, base, reset, nuxt-backend;/, '')
      const blocks = [...top.matchAll(/^(\S[^{\n]*)\{/gm)].map(match => match[1]!.trim())
      expect(blocks.filter(block => block !== '@layer nuxt-backend' && !(['core/components/tokens.css', 'core/components/shared.css'].includes(name) && block === '@layer nuxt-backend-tokens') && !(name === 'core/components/shared.css' && block === '@layer nuxt-backend.shared')), name).toEqual([])
    }
  })

  it('puts the tokens on :root, where every component reads them and any ancestor can override them', () => {
    const declared = tokens.replace(/\/\*[\s\S]*?\*\//g, '')
    expect(declared).toMatch(/@layer nuxt-backend-tokens \{\s*:root \{\s*--bk-accent:/)
    for (const [name, css] of stylesheets) {
      if (name === 'core/components/tokens.css') continue
      // A family token defaults to the shared one; no stylesheet redeclares a shared token.
      expect(css.replace(/\/\*[\s\S]*?\*\//g, ''), name).not.toMatch(/^\s*--bk-[\w-]+:/m)
    }
  })

  it('draws a keyboard focus ring on every button and link the components render', () => {
    // The root every component carries, so a new one has the ring from the start.
    const rule = shared.match(/:where\(\[data-backend\]\) :where\(button:focus-visible, a:focus-visible, summary:focus-visible\) \{([^}]*)\}/)
    expect(rule).not.toBeNull()
    const [, body] = rule!
    expect(body).toContain('outline: 2px solid var(--bk-accent)')
    expect(body).toContain('outline-offset: 2px')
  })

  it('never lays out a whole family: a bare [data-<family>] rule also matches its text', () => {
    // The attribute marks a component's message, actions and buttons as well
    // as its root, so a layout rule on the bare attribute (display: flex,
    // flex-direction: column) stacks the words of a message one per line.
    for (const [name, css] of stylesheets) {
      expect(css.match(/^\[data-[a-z]+\]\s*[,{]/m), name).toBeNull()
    }
  })

  it('leaves the tracking, the split outline widths, the button faces and the press states unset, so an app that sets none sees no change', () => {
    for (const token of [
      '--bk-tracking-heading',
      '--bk-tracking-control',
      '--bk-tracking-label',
      '--bk-border-width-surface',
      '--bk-border-width-control',
      '--bk-background-accent',
      '--bk-background-control',
      '--bk-shadow-control-hover',
      '--bk-shadow-control-active',
      '--bk-offset-control-hover',
      '--bk-offset-control-active',
      '--bk-transition-control',
    ]) {
      expect(defaults[token], token).toBe('inherit')
    }
  })

  it('sets no tracking on a button or a link drawn as one while --bk-tracking-control is unset, so each keeps the page\'s, its reset\'s or the browser\'s', () => {
    // `normal` would override Tailwind's `letter-spacing: inherit` on buttons
    // (in `base`, below the package's layer) and a link's inherited tracking.
    // `revert-layer` takes the layer's declaration back: what stood before it stands.
    let reads = 0
    for (const [name, css] of stylesheets) {
      for (const [, fallback] of css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/var\(--bk-tracking-control(?:, ([^)]*))?\)/g)) {
        reads++
        expect(fallback, name).toBe('revert-layer')
      }
    }
    expect(reads).toBeGreaterThan(30)
  })

  it('tracks every uppercase label from --bk-tracking-label, apart from the headings, each keeping its own while unset', () => {
    // A large title tightens (-0.02em) and a small uppercase label opens up
    // (0.06em): a display face's heading tracking would squeeze the labels.
    let labels = 0
    for (const [name, css] of stylesheets) {
      for (const [, selector, body] of css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        if (!/text-transform: uppercase/.test(body!)) continue
        labels++
        expect(body, `${name} ${selector!.trim()}`).toMatch(/letter-spacing: var\(--bk-tracking-label, -?[\d.]+em\);/)
        expect(body, `${name} ${selector!.trim()}`).not.toContain('--bk-tracking-heading')
      }
    }
    expect(labels).toBeGreaterThanOrEqual(9)
  })

  it('draws every outline from the surface or the control width, falling back to --bk-border-width', () => {
    for (const [name, css] of stylesheets) {
      if (name === 'core/components/tokens.css') continue
      const bare = css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/var\(--bk-border-width-(surface|control), var\(--bk-border-width\)\)/g, '')
      expect(bare, name).not.toContain('--bk-border-width')
    }
  })

  it('colors every checkbox, radio and progress bar from one rule on the root', () => {
    expect(shared).toMatch(/:where\(\[data-backend\]\) \{\s*accent-color: var\(--bk-accent\);/)
    for (const [name, css] of stylesheets) {
      if (name !== 'core/components/shared.css') expect(css, name).not.toContain('accent-color: var(--bk-accent)')
    }
  })

  it('draws the arrow of every select once, and no component\'s rule drops it', () => {
    expect(shared).toMatch(/:where\(select:not\(\[multiple\], \[size\]\)\) \{\s*appearance: none;/)
    for (const [name, css] of stylesheets) {
      if (name === 'core/components/shared.css') continue
      for (const [, selector, body] of css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        // The `background` shorthand resets the image the arrow is.
        if (/\bselect\b/.test(selector!)) expect(body, `${name} ${selector!.trim()}`).not.toMatch(/background:/)
      }
    }
  })

  it('lets every drawn button take the press and the control tracking, and keeps every text button still', () => {
    let drawn = 0
    for (const [name, css] of stylesheets) {
      const rules = [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)]
      for (const [, selector, body] of rules) {
        // The resting shadow reads the press, never the token alone; the
        // offset rides with it, and the tracking with the control face.
        expect(body, `${name} ${selector!.trim()}`).not.toMatch(/box-shadow: var\(--bk-shadow-control\)/)
        if (body!.includes('box-shadow: var(--_bk-press-shadow, var(--bk-shadow-control));')) {
          drawn++
          expect(body, `${name} ${selector!.trim()}`).toContain('translate: var(--_bk-press-offset);')
        }
        if (body!.includes('font-family: var(--bk-font-control, var(--bk-font));'))
          expect(body, `${name} ${selector!.trim()}`).toContain('letter-spacing: var(--bk-tracking-control, revert-layer);')
        if (/box-shadow: none;/.test(body!))
          expect(body, `${name} ${selector!.trim()}`).toContain('translate: none;')
      }
    }
    expect(drawn).toBeGreaterThan(30)
    // The states set the private properties on the elements that press, in the lowest layer.
    const lowest = shared.match(/@layer nuxt-backend-tokens \{([\s\S]*?)\n\}/)![1]!
    expect(lowest).toContain('--_bk-press-shadow: var(--bk-shadow-control-hover);')
    expect(lowest).toContain('--_bk-press-shadow: var(--bk-shadow-control-active, var(--bk-shadow-control-hover));')
    expect(lowest).toContain('--_bk-press-offset: var(--bk-offset-control-active, var(--bk-offset-control-hover));')
    expect(lowest).toContain('transition: var(--bk-transition-control);')
    expect(lowest).toContain('letter-spacing: var(--bk-tracking-heading);')
  })

  it('fills every accent button and every other drawn button from its face token, and no text button', () => {
    let accents = 0
    let controls = 0
    for (const [name, css] of stylesheets) {
      for (const [, selector, body] of css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        const rule = `${name} ${selector!.trim()}`
        // The text on an accent is set for its face token's fill: a button filled past it could not be read.
        const accent = /background: var\(--bk-background-accent, var\(--(?:bk|auth)-accent\)\);/.test(body!)
        expect(body, rule).not.toMatch(/background: var\(--(?:bk|auth)-accent\);/)
        if (/(?:^|[;\s])color: var\(--(?:bk|auth)-on-accent\);/.test(body!)) expect(accent, rule).toBe(true)
        if (accent) accents++
        else if (body!.includes('box-shadow: var(--_bk-press-shadow, var(--bk-shadow-control));')) {
          controls++
          expect(body, rule).toMatch(/background: var\(--bk-background-control, (?:transparent|var\(--bk-surface\))\);/)
        }
        if (/box-shadow: none;/.test(body!) && /translate: none;/.test(body!)) expect(body, rule).toContain('background: none;')
      }
    }
    expect(accents).toBeGreaterThan(30)
    expect(controls).toBeGreaterThan(20)
  })

  it('grounds everything that floats over the page in --bk-background-overlay, with the ink that reads on it', () => {
    // The browser's own pair until an app sets the ground, which the ink then follows.
    expect(defaults['--bk-background-overlay']).toBe('Canvas')
    expect(defaults['--bk-ink-overlay']).toBe('CanvasText')
    expect(tokens).toMatch(/@supports \(color: contrast-color\(red\)\) \{\s*:root \{\s*--bk-ink-overlay: contrast-color\(var\(--bk-background-overlay\)\);/)
    let floating = 0
    for (const [name, css] of stylesheets) {
      if (name === 'core/components/tokens.css') continue
      for (const [, selector, body] of css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        const rule = `${name} ${selector!.trim()}`
        // A ground named here is one an app can't match to its own page.
        expect(body, rule).not.toMatch(/background(?:-color)?:[^;]*\bCanvas\b/)
        // The text around a menu is a header's, in any colour: it takes no part here.
        if (/background:[^;]*var\(--bk-background-overlay\)/.test(body!)) expect(body, rule).not.toMatch(/(?:^|[;\s])color: (?!var\(--bk-ink-overlay\);)/)
        if (!/box-shadow:[^;]*var\(--bk-shadow-overlay\)/.test(body!)) continue
        floating++
        expect(body, rule).toContain('background: var(--bk-background-overlay);')
        expect(body, rule).toContain('color: var(--bk-ink-overlay);')
      }
    }
    expect(floating).toBeGreaterThanOrEqual(8)
  })

  it('never fills with the ink where it sets a text color: the ink is the text\'s color, and would hide it', () => {
    for (const [name, css] of stylesheets) {
      for (const [, selector, body] of css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        if (/background(?:-color)?:\s*(?:var\(--bk-ink\)|currentcolor);/i.test(body!)) expect(body, `${name} ${selector!.trim()}`).not.toMatch(/(?:^|[;\s])color:/)
      }
    }
  })

  it('presses only the element in the state, hovers only under a pointer that hovers, and moves nothing for someone who asked for less motion', () => {
    const lowest = shared.match(/@layer nuxt-backend-tokens \{([\s\S]*?)\n\}/)![1]!.replace(/\/\*[\s\S]*?\*\//g, '')
    // Custom properties inherit: below a link, a label or a summary, each element starts from no state.
    const reset = lowest.match(/:where\(\[data-backend\] :is\(button, a, label, summary\) \*\) \{\s*--_bk-press-shadow: initial;\s*--_bk-press-offset: initial;\s*\}/)
    expect(reset).not.toBeNull()
    // Before the states, so an element in one of its own sets it again.
    expect(lowest.indexOf(reset![0])).toBeLessThan(lowest.indexOf(':hover'))
    // A tap leaves `:hover` on a touch screen: the hover sets the state only under `(hover: hover)`.
    const setsState = /:hover[^{]*\{[^}]*--_bk-press-/
    const hover = lowest.match(/@media \(hover: hover\) \{([\s\S]*?)\n {2}\}/)
    expect(hover?.[1]).toMatch(setsState)
    expect(lowest.replace(hover![0], '')).not.toMatch(setsState)
    // Last, over the hover and the press: no offset and no transition.
    const reduce = lowest.match(/@media \(prefers-reduced-motion: reduce\) \{([\s\S]*?)\n {2}\}/)
    expect(reduce?.[1]).toMatch(/:where\(\[data-backend\]\) :where\(button, a, label, summary\) \{\s*--_bk-press-offset: initial;\s*transition: none;\s*\}/)
    expect(lowest.indexOf(reduce![0])).toBeGreaterThan(lowest.lastIndexOf(':active'))
  })

  it('styles each component and part in a file named after it', () => {
    const named = stylesheets.map(([name]) => name).filter(name => !['core/components/tokens.css', 'core/components/shared.css'].includes(name))
    expect(named.length).toBeGreaterThan(30)
    for (const name of named) expect(name, name).toMatch(/^[a-z]+\/components\/(?:(?:account|admin|workspaces)\/)?(admin|[A-Z]\w+)\.css$/)
  })
})
