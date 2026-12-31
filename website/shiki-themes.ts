// Syntax highlighting in the site's yellow and green and its metal inks.
//
// The site has three colours and no brand hue, so the code blocks get the
// same three. Shiki's default here was @nuxt/ui's Material pair
// (material-theme-lighter / -palenight), which paints comments violet,
// strings lime and numbers orange: hues design.md rules out.
//
// The metal inks carry structure (identifiers, functions, punctuation,
// comments), yellow marks the language's own words (keywords, storage, tags),
// green marks values (strings, numbers, insertions), red marks what is wrong
// (invalid, deleted). By day the yellow is a gold of its own and not the signal's
// orange (`--warn`), which reads as a warning on green glass; it is as light as
// 4.5:1 allows, and bold, because a thin stroke of it goes brown.
//
// A line of code in a text sits in a well, `--sink` in
// assets/css/tokens.css, and a block of it on a screen, `--lcd-page`. Every ink
// clears 4.5:1 on both, which test/docs/design-tokens.test.ts checks; the
// ratios in the comments are those in the well.
//
// `theme` is typed `string | Record<string, string>` by @nuxtjs/mdc, but both
// consumers resolve a ThemeRegistration object at build time (@nuxt/content's
// `_getHighlightPlugin` passes non-strings straight through; @nuxtjs/mdc
// inlines them into its bundled-themes map keyed by `name`). Naming them as
// strings instead would make @nuxtjs/mdc emit an
// `import('@shikijs/themes/<name>')` that cannot resolve, so nuxt.config.ts
// passes the objects directly and casts the narrower type away.

/** The well a line of code sits in, per theme: `--sink`. */
export const CODE_GROUND = { light: '#daf6e4', dark: '#080e0a' } as const

export const codeInk = {
  light: {
    fg: '#101512', //    16.07:1: --ink
    dim: '#1f3a2b', //    10.77:1: identifiers
    punct: '#255c3d', //  6.83:1: punctuation and operators (--ink-dim)
    faint: '#356b4c', //  5.44:1: comments (--ink-faint in a well)
    word: '#786700', //   4.89:1: keywords and tags
    ok: '#01662c', //     6.22:1: strings (green-600)
    okAlt: '#00733a', //  5.20:1: numbers and constants
    err: '#ac0311', //    6.59:1: invalid and deleted (red-600)
  },
  dark: {
    fg: '#e7ece8', //    16.30:1: --ink
    dim: '#c5cec8', //   12.10:1: identifiers
    punct: '#a3ada6', //  8.43:1: punctuation and operators (--ink-dim)
    faint: '#98a29b', //  7.40:1: comments (a step over --ink-faint, for the lit top of the glass)
    word: '#facc15', //  12.73:1: keywords and tags (amber-400)
    ok: '#4ade80', //    11.18:1: strings (green-400)
    okAlt: '#86efac', // 13.88:1: numbers and constants (green-300)
    err: '#f87171', //    7.05:1: invalid and deleted (red-400)
  },
} as const

function machinedTheme(name: string, type: 'light' | 'dark') {
  const c = codeInk[type]
  const bg = CODE_GROUND[type]
  return {
    name,
    type,
    bg,
    fg: c.fg,
    settings: [
      { settings: { foreground: c.fg, background: bg } },
      {
        scope: ['comment', 'punctuation.definition.comment', 'string.comment'],
        settings: { foreground: c.faint, fontStyle: 'italic' },
      },
      {
        scope: ['punctuation', 'meta.brace', 'meta.delimiter', 'keyword.operator', 'punctuation.definition.tag'],
        settings: { foreground: c.punct, fontStyle: '' },
      },
      {
        scope: [
          'keyword', 'keyword.control', 'storage', 'storage.type', 'storage.modifier',
          'variable.language', 'support.type.primitive',
          'entity.name.tag', 'markup.heading', 'keyword.other.unit',
        ],
        settings: { foreground: c.word, fontStyle: type === 'light' ? 'bold' : '' },
      },
      {
        scope: [
          'string', 'string.template', 'constant.character', 'punctuation.definition.string',
          'markup.inline.raw', 'markup.fenced_code', 'markup.inserted',
        ],
        settings: { foreground: c.ok },
      },
      {
        scope: ['constant.numeric', 'constant.language', 'constant.other', 'support.constant'],
        settings: { foreground: c.okAlt },
      },
      {
        scope: [
          'entity.name.function', 'support.function', 'meta.function-call',
          'entity.name.class', 'entity.name.type', 'support.class', 'support.type',
        ],
        settings: { foreground: c.fg },
      },
      {
        scope: [
          'variable', 'variable.other', 'support.variable', 'meta.object-literal.key',
          'entity.other.attribute-name', 'meta.attribute', 'meta.property-name',
        ],
        settings: { foreground: c.dim },
      },
      {
        scope: ['invalid', 'invalid.illegal', 'markup.deleted', 'message.error'],
        settings: { foreground: c.err },
      },
    ],
  }
}

export const codeThemeLight = machinedTheme('nuxt-backend-light', 'light')
export const codeThemeDark = machinedTheme('nuxt-backend-dark', 'dark')
