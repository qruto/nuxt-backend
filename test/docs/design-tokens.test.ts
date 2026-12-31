import { describe, expect, it } from 'vitest'
import { contrast, designDoc, measure, readTokens, resolve, unscopedBridges, withTable } from '../../scripts/design-contrast.mjs'
import { CODE_GROUND, codeInk } from '../../website/shiki-themes'
import { THEME_COLOR } from '../../website/shared/theme-color'
import { read } from './helpers'

// The site's text contrast, measured on the values its stylesheets declare
// (scripts/design-contrast.mjs). A token edit that drops a pair below its
// WCAG bar fails here, and design.md's table follows the tokens.

const tokens = readTokens()
const rows = measure(tokens)

describe('text contrast', () => {
  it.each(rows.map(row => [`${row.ink} on ${row.on}`, row] as const))('%s clears its bar in both themes', (_label, row) => {
    expect(row.light, 'light').toBeGreaterThanOrEqual(row.min)
    expect(row.dark, 'dark').toBeGreaterThanOrEqual(row.min)
  })

  it('is what design.md says (node scripts/design-contrast.mjs --write)', () => {
    const doc = designDoc()
    expect(withTable(doc, rows)).toBe(doc)
  })
})

describe('the per-ground inks', () => {
  // A property declared on :root resolves its var()s there, so one that
  // reads an ink a plaque or a well re-derives (Nuxt UI's --ui-text-muted
  // reads --ink-dim) would carry :root's ink into them unless each scope
  // re-declares it.
  it('reach every :root property that reads them', () => {
    expect(unscopedBridges(tokens)).toEqual([])
  })
})

describe('the browser chrome', () => {
  it('takes the page ground as its theme-color in both schemes', () => {
    expect(THEME_COLOR.light).toBe(resolve(tokens, '--bg', 'light'))
    expect(THEME_COLOR.dark).toBe(resolve(tokens, '--bg', 'dark'))
    // An installed site has one title bar and one splash screen for both.
    const manifest = JSON.parse(read('website/public/site.webmanifest'))
    expect(manifest).toMatchObject({ theme_color: THEME_COLOR.dark, background_color: THEME_COLOR.light })
  })
})

describe('code', () => {
  it('sits on the well the stylesheet gives it', () => {
    expect(CODE_GROUND.light).toBe(resolve(tokens, '--sink', 'light'))
    expect(CODE_GROUND.dark).toBe(resolve(tokens, '--sink', 'dark'))
  })

  it.each(['light', 'dark'] as const)('paints every token in a %s ink that clears 4.5:1', (theme) => {
    for (const [role, ink] of Object.entries(codeInk[theme])) {
      expect(contrast(ink, CODE_GROUND[theme]), role).toBeGreaterThanOrEqual(4.5)
      // A code block's own glass (`lcd-page`), at its lightest and at its foot.
      for (const glass of theme === 'light' ? ['--lcd-page-lit', '--lcd-page-foot'] : ['--lcd-lit', '--lcd-foot']) {
        expect(contrast(ink, resolve(tokens, glass, theme)!), `${role} on ${glass}`).toBeGreaterThanOrEqual(4.5)
      }
    }
  })

  // The button is laid over the block: the glass has to be the class app.css looks for.
  it('keeps its first line clear of the copy button', () => {
    const glass = /^div:not\(:has\(> \.code-plate\), \.code-plate ~ \*\) > pre\.([\w-]+) \{ padding-right/m.exec(read('website/app.css'))?.[1]
    expect(glass).toBeDefined()
    expect(read('website/app.config.ts')).toMatch(new RegExp(`\\bpre: \\{ slots: \\{ base: '[^']*\\b${glass}\\b[^']*', header: 'code-plate'`))
  })

  it('is in the inks design.md lists', () => {
    const doc = designDoc()
    for (const role of ['word', 'ok', 'okAlt'] as const) {
      expect(doc).toContain(`| \`${codeInk.light[role]}\` | \`${codeInk.dark[role]}\` |`)
    }
  })

  // Nuxt UI breaks a long line, and the glass is what scrolls instead.
  it('scrolls a long line and never breaks it', () => {
    expect(read('website/app.config.ts')).toMatch(/\bpre: \{ slots: \{ base: 'lcd lcd-page whitespace-pre /)
    expect(/@utility lcd-page \{[^&]*\n {2}overflow-x: auto;/.exec(read('website/assets/css/console.css'))).not.toBeNull()
  })

  // Sentences, not code: the block before the links that hand it to an agent.
  it('breaks the lines of an agent prompt', () => {
    expect(read('website/app.css')).toMatch(/div:has\(\+ \.agent-prompt-links\) > pre\.lcd-page \{\n {2}white-space: pre-wrap;/)
    expect(read('website/components/AgentPromptLinks.vue')).toContain('<div class="agent-prompt-links ')
  })

  it('ends the fade before the copy button where the lane does', () => {
    const css = read('website/app.css')
    expect(css).toMatch(/> pre\.lcd-page \{ padding-right: var\(--copy-lane\); \}/)
    expect(css).toMatch(/mask: linear-gradient\(270deg, #000 calc\(var\(--copy-lane\) - 0\.25rem\), transparent var\(--copy-lane\)\);/)
  })
})
