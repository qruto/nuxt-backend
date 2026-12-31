# Design — nuxt-backend.dev

The site is a machine room lit by its own screens: near-black metal, green
lettering on glass, three signals and no brand colour. By day the same room is
clean and the palest green, and its screens are lit still: green glass with dark
green lettering, the brightest thing on the page. The titles are Jersey 20, drawn in pixels as the
icons are, and the rest of the type is Anybody, Martian Mono and Handjet. This file is the *why* and the *how*; the values live in code:

| What | Where |
| --- | --- |
| Tokens: grounds, inks, signals, depth | [`assets/css/tokens.css`](./assets/css/tokens.css) |
| Parts: faces, wells, chrome, relief | [`assets/css/depth.css`](./assets/css/depth.css) |
| Parts: keys, lights, the LCD | [`assets/css/console.css`](./assets/css/console.css) |
| Ramps, fonts, Nuxt UI bridges, element defaults | [`app.css`](./app.css) |
| Part components | `components/{Led,Strip,Key,Lcd}.vue` |
| Code colours | [`shiki-themes.ts`](./shiki-themes.ts) |
| Every part on one page | `/__parts`, under `nuxt dev` only |

---

## 1. One light source

Light falls from **straight above**. Every highlight, shadow and gradient
follows from it:

- **highlights** sit on the top edge, never on a side;
- **shadows** fall straight down, so a shadow has no x offset;
- **gradients** run lighter at the top, darker toward the foot;
- **engraving** is subtractive: a cut's upper wall is in shadow and its lower
  lip catches light; embossing flips the two.

A screen is the one other light. At night it spills on the page round it, in the
colour of its own glass: one layer of the signal's bloom, faint and **as wide on
every side**. It has no offset: light that gathers under a screen says the
screen hangs over the page, and then the recess is gone. The first screen has
the most of it (`lcd-cast`). **No line is lit at the glass's foot.**
A screen lit at both ends has no light above it, and its foot looks flat where
its top looks round.

## 2. Materials

The whole site sits on **one ground**, the homepage and the docs alike, and it
has two states: the room at night (the reference) and
the room by day. The reader's operating system picks which; there is no toggle.

**The two themes are matched by eye, not by inversion.** Both must give one
impression: a clean ground, crisp parts, and the screens as the thing that
shines. What carries it differs:

| | By night | By day |
| --- | --- | --- |
| A screen stands out by | light: glyphs far brighter than the ground | colour: saturated green glass, since nothing is brighter than white |
| A glyph is | the light | the dark segment in front of the light, with a pale shade of it underneath |
| A part is raised by | a lit rim over deep shade | a hairline and a contact line; the cast is barely there |
| A well is | near-black | one step under the ground, never a mid grey |
| A screen lights | a breath of the page round it | nothing: its colour is enough |
| Dirt looks like | a pale sheet or a grey haze | mid greys, wide soft shadows, a glow on the page, a colour laid over a grey |
| A menu opens as | the lit glass | near-white glass, edged in green, as white as the key it comes out of |


- **The ground** (`--bg`, painted by `--matte-bg`): near-black, or the palest
  green by day, with one soft light from the top of the page.
- **Faces** are raised off it and sit lighter: `--surface`, `--surface-hi`.
- **Wells** are milled into it and sit darker: `--sink`, with `--seam` the dark
  line between two machined parts. A well is shallow: its lip shades the first
  few pixels, and nothing glows inside it.
- **The LCD** carries what the site shows, and it is always on: at night lit
  glyphs on near-black glass; by day green glass, brightest in the middle,
  in a deeper green bezel, with dark green glyphs. What glows by day is the
  `--*-bloom` of a signal, a brighter colour than the lamp's, because light
  shows on a pale page only as colour. Code, which is read line by line in
  colours of its own, takes `lcd-page`: the same lit green by day, a few tones
  paler, with the lines of its pixels drawn both ways. It has no bezel: one line
  round it, a pixel wide on every side, with no light or wall beside it. The
  homepage's screens have that line in place of the bezel too.

Every neutral has the green's hue. At night it is at almost no chroma, so the
metal reads as one material with the screens. By day a grey beside green glass
is dirt, so everything on the page but a white face and the body text is plainly
green: the ground, the edges, the wells, the shades, the second and the third
ink. Lighter than
the ground reads as closer, darker as recessed, before a single shadow is
added.

---

## 3. Palette and tokens

There is **no brand colour**. The only chroma is three status signals, which
are the site's main colours **and** its live-status language (LEDs, doctor
findings, delivery outcomes), so a green key and a green LED say the same
thing: *go*.

| Signal | Token family | Means | Nuxt UI aliases |
| --- | --- | --- | --- |
| **Green** | `--ok` `--ok-press` `--ok-soft` `--ok-dim` `--ok-glow` `--ok-lit` `--on-ok` | go · ok · live · **the primary action** · focus | `primary`, `success` |
| **Yellow** | `--warn` `--warn-press` `--warn-soft` `--warn-dim` `--warn-glow` `--warn-lit` `--on-warn` | attention · idle · **secondary** · experimental · notes | `secondary`, `info`, `warning` |
| **Red** | `--err` `--err-press` `--err-soft` `--err-dim` `--err-glow` `--err-lit` `--on-err` | danger · error · **destructive** | `error` |

Each family reads the same way:

- **the signal** (`--ok`): text-safe on the ground, the faces and the wells in
  both themes, so one token is the label, the hairline and the button fill;
- **`-lit`** the lit LED, strip, glyph or fill: the reference value by night (`#4ade80`,
  `#facc15`, `#f87171`), a deeper and more vivid one by day (`#02d463`,
  `#ffb413`, `#fc4543`), and display-p3 on a screen that shows it
  (`@media (color-gamut: p3)`). On the LCD the glass has signals of its own
  (`--lcd-ok` …), which the `lcd` part puts in place of the lamps', so the
  same classes read on it by night and by day;
- **`-press`** the hover fill · **`-soft`** text on a tinted chip · **`-dim`** a
  faint tint *behind* a pill or a row · **`-glow`** the translucent colour of
  the `--glow-*` shadows · **`-on`** lettering on a filled control.

**Lettering on a coloured ground is a dark shade of that colour, never black.**
A sentence on green glass is dark green (`--lcd-ink`), on an orange one dark
orange (`--lcd-orange-ink`), and a key moulded of the glass is lettered in the
same ink. The page's own `--ink` is for the neutral faces alone.

**No grey and no white of the page on a coloured ground.** Next to a colour a
neutral is dirt. A screen, its socket, the keys beside it, the wells in it and
every edge of theirs are shades of one light, from its palest tint (`--pale`,
which a lit edge is by day in place of white) to its deepest. One block at the
foot of tokens.css works them all out from two colours: `--tone`, the glyph's,
and `--light`, what it gives off.

Light versus dark is the *ramp*, not a second palette. Dark text runs each
ramp's **400** step, which *is* the lit signal. Light text runs **500**: a lit
signal on a light ground is far below 4.5:1 (the reference yellow is 1.1:1),
so light pages read the same hue deep enough to be text. At the yellow's hue
that is olive, and at amber's brown; both read as dirt on a white page and on
green, so light text takes a burnt orange (`#b04300`). Nuxt UI binds its
aliases to the same steps (500 light, 400 dark), so the docs chrome and the
parts show one signal. "amber" is the ramp that carries the yellow, named
for the alias it backs.

| Token | Light | Dark |
| --- | --- | --- |
| `--bg` · `--surface` · `--surface-hi` · `--sink` · `--seam` | `#f3f9f5` · `#ffffff` · `#ffffff` · `#daf6e4` · `#9fd4b4` | `#101512` · `#181e1b` · `#212824` · `#0a120d` · `#1b2a21` |
| `--ink` · `--ink-dim` · `--ink-faint` | `#101512` · `#255c3d` · `#356b4c` | `#e7ece8` · `#a3ada6` · `#929c95` |
| `--lcd-ground` · `--lcd-ok` · `--lcd-warn` · `--lcd-ink` | `#c0ffcf` · `#015e28` · `#a03c00` · `#0b4a25` | `#17231b` · `#4ade80` · `#facc15` · `#cdf5da` |
| `--ok-bloom` · `--warn-bloom` · `--err-bloom` (never text) | `#02e36a` · `#ffb848` · `#ff645f` | the lit signal |
| `--ok` · `--warn` · `--err` | `#007936` · `#b04300` · `#c90f1a` (500) | `#4ade80` · `#facc15` · `#f87171` (400) |
| `--on-ok` · `--on-warn` · `--on-err` | `#fff` | `#052912` · `#1a1200` · `#1c0707` |
| `--trim` (never text) | `#7cc096` | `#59635c` |

Every token is declared once. Colours that differ by theme use `light-dark()`,
and so does every layer of every shadow: a layer keeps its geometry in both
themes and changes only its colour, so a token follows the page's
`color-scheme` (the OS preference, through the `html.dark` / `html.light` bridge
in app.css that color-mode and the QA hooks set). `light-dark()` takes colours only, so a
gradient that differs by theme composes per-stop tokens (`--key-face` from
`--key-hi`, `--key-mid`, `--key-lo`).

### Contrast

A raised face is lighter than the ground in both themes and a well is darker,
so an ink that clears its bar on the ground can miss it on either. The blocks at
the end of tokens.css re-derive the text inks per ground, and small red on a
dark plate takes the soft red. A property that reads one of these inks resolves
it where it is declared, so Nuxt UI's `--ui-text-muted` and `--ui-text-dimmed`
bridges are re-declared in each block too, or `text-muted` on a plaque would
read the ground's ink.

Each row is the worst ground of its scope, with every translucent layer the
stylesheet paints composited where it is strongest: **ground** is `--bg` and its
light at the peak; **raised** is `--surface`, `--surface-hi`, `--unit-lo` and a
plaque at its lit top and its foot; **well** is `--sink`. The LCD's glyphs are
measured on the glass at its top, its middle and its foot, under the sheen that
lies over the text too, in sRGB and on a P3 screen. Large glyphs
(`--lcd-ok-big`, from 24px up) take the 3:1 bar of large text. A focus ring is a UI
component: 3:1 (WCAG 1.4.11). Every pair, measured on the declared values by
`scripts/design-contrast.mjs` (`test/docs/design-tokens.test.ts` fails when one
drops below its bar, when this table is stale, or when a `:root` property that
reads a per-ground ink is not re-declared in every block; `pnpm generate`
rewrites the table):

<!-- contrast:start -->
| Ink | On | Light | Dark | Bar |
| --- | --- | --- | --- | --- |
| `--ink` | ground | 17.29:1 | 13.54:1 | 4.5:1 |
| `--ink` | raised | 17.23:1 | 12.06:1 | 4.5:1 |
| `--ink` | well | 16.07:1 | 16.30:1 | 4.5:1 |
| `--ink-dim` | ground | 7.35:1 | 7.01:1 | 4.5:1 |
| `--ink-dim` | raised | 7.33:1 | 6.69:1 | 4.5:1 |
| `--ink-dim` | well | 7.35:1 | 8.43:1 | 4.5:1 |
| `--ink-faint` | ground | 5.86:1 | 5.72:1 | 4.5:1 |
| `--ink-faint` | raised | 5.84:1 | 5.81:1 | 4.5:1 |
| `--ink-faint` | well | 6.03:1 | 6.63:1 | 4.5:1 |
| `--ok` | ground | 5.20:1 | 9.29:1 | 4.5:1 |
| `--ok` | raised | 5.18:1 | 8.28:1 | 4.5:1 |
| `--ok` | well | 4.83:1 | 11.18:1 | 4.5:1 |
| `--warn` | ground | 5.39:1 | 10.57:1 | 4.5:1 |
| `--warn` | raised | 5.37:1 | 9.42:1 | 4.5:1 |
| `--warn` | well | 5.01:1 | 12.73:1 | 4.5:1 |
| `--err` | ground | 5.52:1 | 5.85:1 | 4.5:1 |
| `--err` | raised | 5.50:1 | 7.60:1 | 4.5:1 |
| `--err` | well | 5.13:1 | 7.05:1 | 4.5:1 |
| `--engrave-ink-sm` | ground | 5.86:1 | 5.72:1 | 4.5:1 |
| `--engrave-ink-sm` | raised | 5.84:1 | 5.81:1 | 4.5:1 |
| `--engrave-ink-sm` | well | 6.03:1 | 6.63:1 | 4.5:1 |
| `--emb-ink` | ground | 5.07:1 | 13.13:1 | 4.5:1 (raised titles) |
| `--emb-ink` | raised | 5.05:1 | 11.70:1 | 4.5:1 (raised titles) |
| `--emb-hi` | ground | 4.74:1 | 14.66:1 | 4.5:1 (raised titles) |
| `--emb-hi` | raised | 4.72:1 | 13.06:1 | 4.5:1 (raised titles) |
| `--emb-lo` | ground | 8.73:1 | 8.77:1 | 4.5:1 (raised titles) |
| `--emb-lo` | raised | 8.70:1 | 7.81:1 | 4.5:1 (raised titles) |
| `--focus` | ground | 5.20:1 | 9.29:1 | 3:1 (focus ring) |
| `--focus` | raised | 5.18:1 | 8.28:1 | 3:1 (focus ring) |
| `--focus` | well | 4.83:1 | 11.18:1 | 3:1 (focus ring) |
| `--key-ink` | `--key-hi`, `--key-mid`, `--key-lo` | 10.97:1 | 8.49:1 | 4.5:1 |
| `--key-ink` | `--key-down-hi`, `--key-down-lo` | 9.95:1 | 11.88:1 | 4.5:1 |
| `--ok` | `--key-down-hi`, `--key-down-lo` | 4.65:1 | 8.98:1 | 4.5:1 |
| `--key-warn-ink` | `--key-hi`, `--key-mid`, `--key-lo`, `--key-down-hi`, `--key-down-lo` | 6.15:1 | 8.99:1 | 4.5:1 |
| `--key-err-ink` | `--key-hi`, `--key-mid`, `--key-lo`, `--key-down-hi`, `--key-down-lo` | 6.35:1 | 5.90:1 | 4.5:1 |
| `--go-ink` | `--go-hi`, `--go-lo`, `--ok-lit` | 5.85:1 | 6.07:1 | 4.5:1 |
| `--go-ink` | `--go-down-hi`, `--go-down-lo` | 5.13:1 | 4.60:1 | 4.5:1 |
| `--on-ok` | `--ok` | 5.54:1 | 9.04:1 | 4.5:1 |
| `--on-warn` | `--warn` | 5.75:1 | 12.13:1 | 4.5:1 |
| `--on-err` | `--err` | 5.89:1 | 7.01:1 | 4.5:1 |
| `--lcd-ok` | `--lcd-lit`, `--lcd-ground`, `--lcd-foot` under `--lcd-sheen` | 5.57:1 | 6.29:1 | 4.5:1 |
| `--lcd-warn` | `--lcd-lit`, `--lcd-ground`, `--lcd-foot` under `--lcd-sheen` | 4.76:1 | 7.12:1 | 4.5:1 |
| `--lcd-err` | `--lcd-lit`, `--lcd-ground`, `--lcd-foot` under `--lcd-sheen` | 5.62:1 | 5.83:1 | 4.5:1 |
| `--lcd-ok-big` | `--lcd-lit`, `--lcd-ground`, `--lcd-foot` under `--lcd-sheen` | 4.78:1 | 6.29:1 | 3:1 |
| `--lcd-ok-soft` | `--lcd-lit`, `--lcd-ground`, `--lcd-foot` under `--lcd-sheen` | 3.91:1 | 7.90:1 | 3:1 |
| `--lcd-ink` | `--lcd-lit`, `--lcd-ground`, `--lcd-foot` under `--lcd-sheen` | 7.13:1 | 9.08:1 | 4.5:1 |
| `--lcd-warn` | `--lcd-amber-lit`, `--lcd-amber-ground`, `--lcd-amber-foot` under `--lcd-sheen` | 4.81:1 | 7.42:1 | 4.5:1 |
| `--lcd-amber-ink` | `--lcd-amber-lit`, `--lcd-amber-ground`, `--lcd-amber-foot` under `--lcd-sheen` | 7.25:1 | 9.48:1 | 4.5:1 |
| `--lcd-cyan` | `--lcd-cyan-lit`, `--lcd-cyan-ground`, `--lcd-cyan-foot` under `--lcd-sheen` | 5.50:1 | 6.54:1 | 4.5:1 |
| `--lcd-cyan-ink` | `--lcd-cyan-lit`, `--lcd-cyan-ground`, `--lcd-cyan-foot` under `--lcd-sheen` | 6.46:1 | 9.03:1 | 4.5:1 |
| `--lcd-orange` | `--lcd-orange-lit`, `--lcd-orange-ground`, `--lcd-orange-foot` under `--lcd-sheen` | 4.55:1 | 6.15:1 | 4.5:1 |
| `--lcd-orange-ink` | `--lcd-orange-lit`, `--lcd-orange-ground`, `--lcd-orange-foot` under `--lcd-sheen` | 7.06:1 | 9.11:1 | 4.5:1 |
| `--lcd-pink` | `--lcd-pink-lit`, `--lcd-pink-ground`, `--lcd-pink-foot` under `--lcd-sheen` | 5.19:1 | 6.57:1 | 4.5:1 |
| `--lcd-pink-ink` | `--lcd-pink-lit`, `--lcd-pink-ground`, `--lcd-pink-foot` under `--lcd-sheen` | 6.86:1 | 9.53:1 | 4.5:1 |
| `--lcd-err` | `--lcd-red-lit`, `--lcd-red-ground`, `--lcd-red-foot` under `--lcd-sheen` | 4.52:1 | 6.47:1 | 4.5:1 |
| `--lcd-red-ink` | `--lcd-red-lit`, `--lcd-red-ground`, `--lcd-red-foot` under `--lcd-sheen` | 6.45:1 | 9.43:1 | 4.5:1 |
| `--lcd-ok` (display-p3) | `--lcd-lit`, `--lcd-ground`, `--lcd-foot` under `--lcd-sheen` | 5.57:1 | 7.69:1 | 4.5:1 |
| `--lcd-warn` (display-p3) | `--lcd-lit`, `--lcd-ground`, `--lcd-foot` under `--lcd-sheen` | 4.76:1 | 7.72:1 | 4.5:1 |
<!-- contrast:end -->

The code inks (`shiki-themes.ts`) are measured in the same test, against their
well and against the glass of a block at its lightest and at its foot.

### Code

Yellow is for the language's own words, green for values, and the metal's inks
for the rest: names, functions, punctuation, comments. Red is left for what is
wrong: an invalid token, a deleted line.

| Ink | Is | Light | Dark |
| --- | --- | --- | --- |
| yellow | keywords, tags | `#786700` | `#facc15` |
| green | strings | `#01662c` | `#4ade80` |
| green, a step lighter | numbers, `true`, `undefined` | `#00733a` | `#86efac` |

**By day the yellow of code is a gold, not the signal's orange.** `--warn` on
green glass is the one warm thing on a cool page, and a keyword in it reads as a
warning. The gold is as light as 4.5:1 allows. At night it is the lit signal. Both
are in the text's own weight.

### Rules

1. **Never engrave a signal.** Relief is for the metal's inks; a signal sits
   *on* the metal, crisp, like a lamp in a milled pocket.
2. **Never fill more than a control.** A signal fills a key, a toggle track, an
   LED, a pill: never a panel, a hero, a section.
3. **One signal per element.** A control is green *or* yellow *or* red; a
   status row carries one LED.
4. **The metal carries structure.** Hierarchy and depth come from the neutrals
   and the ladder; colour only ever says *go / look / stop*. In a table the
   colour is the answer's (supported, or not), never the column's owner's.
5. **Text is the signal, not the tint.** `-dim` tints sit behind text and never
   carry it.
6. **Lit is not text.** `--*-lit` is for lights; text on a light page uses the
   signal.

---

## 4. Type

| Face | Role | Width |
| --- | --- | --- |
| **Jersey 20** | titles, menus, the wordmark, the names on keys and tabs (`--font-display`) | one width, one weight |
| **Anybody** | prose (`--font-sans`) | 100 % |
| **Martian Mono** | code, labels, keys, tables (`--font-mono`) | 87.5 % in code; 100 % in labels and keys |
| **Handjet** | the LCD's glyphs only (`--font-lcd`) | — |

These four are the only families on the site (the design-parts test holds
it). @nuxt/fonts self-hosts them, Anybody and Martian Mono with their width axis; `check-website-css`
fails the build when the axis goes missing. The width of code
is an element default in Tailwind's base layer (app.css), so a part or a
utility that sets its own width wins: `stamp` and `k` at 100 %.

**What names a thing is drawn in the pixels of its icon.** A title, an entry of
a menu, a tab and a key with a name on it stand beside Pixelarticons, so they
are lettered in `font-display`. The face has one weight, so nothing in it is ever
bold: a title is told from the text by its size, its relief and its colour. Its
letters are small for their size, so `font-size-adjust` sets them as tall as
the prose's (app.css). A sentence is never set in it.

While a face loads, each prose and code stack falls back on a metric-matched local face: a
system face scaled to the web font's average glyph width at that width and
weight, with the web font's ascent and descent, so a line keeps its length and
its height and the page does not reflow when the font lands. A title falls back on
the system's own face, held to its height by `font-size-adjust`. app.css writes
`Anybody Fallback` and `Martian Mono Fallback`, one face per width the site
sets and per weight band (@nuxt/fonts writes none for a global family);
@nuxt/fonts writes Handjet's. `check-website-css` fails the build when one goes
missing.

- Prose: Anybody 400/500, sentence case, about 68 characters to a line.
- Headings h1–h4: sentence case (`pnpm docs:style`), `font-display`, and no full
  stop: a title is a name.
- **The way into the docs belongs to the block it is in**, and no block has a
  "read more" of its own: a key says what the reader does next, with a picture
  of it ("Sell credits", "Set up sign-in"), never "docs". Words under a screen
  are one link, title and text (`<HomeWords>`), with that key under them, in the
  screen's colour. An opening
  paragraph links its key phrase (`<DocsLink>`), in the sentence's ink over a
  thin green line. A screen with a choice on it has the key on its glass
  (`<HomeManual>`), and it follows the choice.
- **Uppercase is for labels only**: `stamp`, keys, LCD lines. One recipe, the
  `stamp` part, so a label never gets hand-rolled tracking.
- Inline code may break anywhere: Martian Mono is wide enough that a long name
  would push a phone page sideways.
- **A line of a code block never breaks**: broken, it reads as two lines. The
  block scrolls sideways, and the page doesn't. A long line ends cleanly at the
  line round the block, with no shade there. A block that scrolls takes the
  focus, for the arrow keys (`plugins/code-scroll.client.ts`: Safari doesn't
  give it by itself). Where the copy button lies on the code, the line ends
  before it. A prompt for an agent is sentences, so it does break (app.css).

---

## 5. Depth

**Four levels, and nothing between them.** An element is on one of them because
of what it does:

| Level | What stands there | How it is drawn |
| --- | --- | --- |
| **−1** a well | what a reader fills or has chosen, and what a value sits in: `slot`, `field`, the chosen row | a deeper tint of the very face it is cut in, shade under its top edge, a lit lip below |
| **0** the ground | the page, a place to go | nothing |
| **1** a plate, a screen, and what works a screen | `unit`, `plaque`, `lcd`, `bank` | a plate has a lit rim and a soft cast. A screen stands in a **socket** cut in the face around it, its floor in the shade of the screen's own colour: darkest for a few pixels under its upper wall, even below that, with a crisp dark edge over it and a lit lip under it. The glass in it is convex, so it is drawn the other way round: lit along the top, deeper in its own colour at the foot. A menu floats, so it has no socket; nor has a block of code, which stands in the middle of a text: it has a 1px `--frame`, round its filename plate too, and nothing beside that line. **Every screen of the homepage is drawn the same way:** one line round it (`lcd-line`), and round a device of several pieces and between them (`socket-line`) |
| **2** a key | what a reader presses: `k`, `cap`, the keys of a list | a 1px wall under its face, whatever its size; a key as large as a card (`keycap`) and a maker's `cap` stand on 2px |

**A material has six colours, and a level has one recipe.** What a part is made
of says only the colours of its relief; how high it stands says the geometry,
which is written once, at the foot of tokens.css:

| Colour | What it is |
| --- | --- |
| `--lit` · `--foot` | the light along a face's top edge, and the shade where it turns away at its foot |
| `--key-wall` · `--cast` | the wall a key stands on, and what it casts |
| `--dent` · `--lip` · `--rim` | the shade under the top edge of a cut, the lit lip below it, and the line around it |
| `--line` | the thin frame round a face, of the face's own colour |
| `--cut` · `--cut-lip` | a line between two parts: a dark pixel, and the light it lets by under it |
| `--fall` | how far down a face the light from above comes: 9rem at most, however tall the face is |

| Recipe | Level | Geometry |
| --- | --- | --- |
| `--slot` | −1 | a 1px `--rim` all round, a 2px step of `--dent` under the top edge, a 1px `--lip` under the cut |
| `--raised` | 1 | a 1px `--lit` top edge, a 1px `--foot` |
| `--key-shadow` | 2 | `--raised` on a 1px `--key-wall`, and a 3px `--cast` |
| `--key-shadow-down` | 2, pressed | a 1px `--dent` under the top edge, a 1px `--lip` at the foot, and no wall |

Metal has the six at the top of tokens.css, a coloured ground works out its own
at the foot of it, and the GO key's are in console.css, so a pale key and the
green one beside it are one key in two colours. A `slot` on the glass is cut in the glass, and a key on it is no key at all: the
screen draws it (`k-lcd`): it is moulded of the screen's light. A new part takes a recipe;
it never writes a shadow of its own. `/__parts` shows the levels side by side on
every material.

**Light and shade weigh the same.** A face has one pixel of light along its top
and one of shade at its foot, and a cut the same two the other way up. A foot
heavier than the top is all one sees of a small key, and a dark bar under a pale
one makes it look thick. What is pressed or current goes down a pixel and has
the two swapped: it reads as pushed in, not as painted. The shade at the top of
a recess is only a little deeper than its rim, or the rim looks thick on one side
and missing on the other.

**Light has a length, not a share.** A face is lit along its top and is its own
colour below that, after `--fall` at the latest. A gradient in percent alone
stretches with the block, so a search as tall as the screen would be lit to its
middle. A recipe writes `min(45%, var(--fall))`.

**Every block has a thin frame, of its own colour.** One pixel of `--line` round
a plate, a key and a screen, a step deeper than the face: the block then ends
where it ends on any ground. The light on it is not a second frame, and what comes up under a pointer
(`k-flat`, `place`) has that one line (`--plate-line`) and no shaded foot inside it. A screen's
top edge is its palest tint and dies away down its sides, because the light
comes from above. A sheet that floats over the page, a menu or a drawer, has one
even frame all round.

**A line between two parts is a cut.** The dark pixel is on top and the lit one
under it (`--cut` over `--cut-lip`), as light from above draws a groove. A lone
light line on metal is a scratch, and a lone dark one is a print.

**An edge is crisp.** A lit edge, the foot of a glass, the step of a cut and the
wall under a key are bands of one colour, one or two pixels high, with no blur at
all. A lamp and a lit strip have no halo by day.
**The smaller a part, the less blur it has.** By day lettering, a mark and a key
have none: what stands them up is drawn in whole pixels of the reader's screen
(`--dot-px`), since a part of a pixel comes out as a smear too.
Blur is for what a part casts on the page, and a cast is a shade: it has no
colour of its own, so nothing on the metal seems to glow at its edges. A blurred
edge reads as a smudge, and the whole part as out of focus.

**Where the reader is, is a recess.** The page in the sidebar, the section in the
docs' tabs, a menu that is open and the header's own section are all sunk in the
plate, a well of their own size with a crisp rim, lettered green. A lit line under
or beside a name is only ever drawn along an edge that is there: one that hangs
in the air under a word belongs to nothing.

**Corners are concentric.** The inner radius is the outer one less the gap
between them, so the band between two edges has one width all the way round. A
face says its padding once, as `--gap`, and a screen in it works out its
corner from `--r-lg`; a copy key does the same from its well's `--slot-r`.
Never give a nested part the radius of its parent. **Where two pieces of a
`socket` meet, their corners are 3px** (`--joint`), on both sides of the gap: a
screen and its keys then have one outline, and read as one instrument cut in
two. The corners on the outside stay concentric. The whole site has one
ladder: 26px (`--r-lg`) for a screen or a plate, 14px (`--r`) for a well or a
menu that holds lines, 10px (`--r-sm`) for a control one line high (a key, a
`bank`, a field) and 6px (`--r-xs`) for a chip. Any other radius is worked out
from one of these and a gap: 18px is a piece in a socket (26 less 8), and also a
one-line well round a key (10 plus 8). A part that stands alone never keeps the
corner it had inside another.

**Nothing nests three deep.** A plate holds screens and wells, a screen holds
wells and keys, and that is the end of it. What needs one more box needs a
hairline.

**What belongs to a screen lies in its socket, level with it.** The recess is
cut longer (`socket`) and takes the screen and, beside it, the keys that work it
(`bank`), the list it is chosen from, or a second glass that reads it out. The
pieces stand at one height: a strip of keys has no wall and no cast there, only
the lit top edge and the shaded foot the glass has, and a key of it goes down
when it is pressed. The socket's floor is one width around them (`--socket`,
8px) and half that between them (`--split`): a screen is nearer to its keys than
to the edge, because the two are one instrument. On the homepage both widths are
one pixel (`socket-line`), and the pieces are one device with a line through it. The words under a socket start 12px in: where the screen starts, and
4px more for its round corner. Two things stay out: those words, and a control that
changes one line on the glass, which stands on the glass beside that line.

**Keys are small.** A key on the homepage or in the docs is one line high, its
picture before its name. A tall key with a picture over a name is for a panel
the reader works all the time, never for a choice of three.

**One colour to a screen.** A screen is lit in one hue, its group's: green for
access, cyan for data and AI, orange for customers, pink for operations. What
goes wrong turns the whole glass (`hue-red`, `lcd-warn`), and nothing on a glass
is lettered or drawn in another signal's colour: red on green, or green on
amber, mixes into mud. What is off is the same ink, dimmed.

**A pointer is answered at once.** A hover comes on with no transition and
fades out in a tenth of a second, so a lit key is always the one under the
pointer. A hover changes light, never place: nothing lifts, grows or slides.
Its light is flat and even, a tint over the whole face, with a crisp line round
a key that stands alone. A blurred glow inside a key is a stain, by day most of
all.

**A screen answers with its pixels, and only gets brighter.** The lamp behind
the glass comes to the pointer: the pixels round it light up, by day in the
glass's palest tint and at night in its glow. A press sends a ring of them out
from the finger. The words stay as they are, on top. A screen is never dimmed
or shaded, under a pointer or a press, and it throws no colour on the page: a
grey over a colour is dirt.

**A choice changes the words, never the place of anything.** The answers a
screen can give are laid in one cell of its grid, top edges together, so the
longest gives it its size and the next one down never moves.

Every raised shadow is **two shadows doing two jobs** plus a rim: a tight
**contact** shadow under the element, a soft **cast** below it, and a 1px lit
**rim** along the top edge. As elevation rises the contact fades and the cast
grows. Resting UI whispers: blur under 8px, offset under 4px.

| Token | Use |
| --- | --- |
| `--elev-0` | flush: a lit rim and a hairline |
| `--elev-1` | resting: button, pill, card, tile |
| `--elev-2` | hover, a lifted card |
| `--elev-3` | dropdown, popover |
| `--elev-4` | modal: the cast alone |
| `--scrim` | what a modal lays over the page behind it |
| `--inset-1` · `--inset-2` | wells, inputs, tracks, the pressed state |
| `--plaque` · `--plaque-hi` | the raised panel, at rest and on hover |
| `--slot` | a milled well, deeper than `--inset-2` |
| `--raised` | a face level with the glass beside it: a bank of keys |
| `--key-shadow` · `--key-shadow-down` | a key at rest and pressed |
| `--unit-shadow` · `--unit-bevel` | the console slab and its rim |

No edge at night is black: a rim, a seam, a slot and the wall a key stands on
(`--key-wall`) are deep green, and a coloured key's wall is its own colour,
deeper. **A wall is always deeper than the foot of its face,** by day and by
night: a lighter one reads as a grey lip, and the key as hollow. By day it is
only a few steps deeper, because a vivid bar under a pale key is all one sees.

**One shade and one light.** Every grey has the ground's hue. Every shade is
`rgb(0 104 48)` by day and `rgb(2 12 7)` at night, and every lit edge at night
`rgb(200 255 220)`, each at some alpha; a shade of another hue shows at once
beside them. By day a shade is a few percent: a deep soft one on a pale page
reads as dirt, so an edge and a contact line do its work.

**Glows** are signals: `--glow-ok` (an LED), `--glow-ok-soft` (a resting
primary), `--glow-ok-ring` (an active control), and the same for `warn` and
`err`. A glow is appended to an elevation, never replaces it, and lands on a
control or a light, never on a panel.

---

## 6. Parts

Every part is a Tailwind `@utility`: one class, one complete recipe, in the
utilities layer. A **modifier** never repeats a recipe; it sets the custom
properties its part reads, so parts and modifiers compose in any order
(`k k-xs k-go`, `slot slot-pill`, `led led-warn`).

| Part | What it is | Modifiers |
| --- | --- | --- |
| `plaque` | the raised panel; a link or button plaque lifts on hover and rings green on focus | — |
| `unit` | the console slab, with a bevelled rim | `unit-float` (a sheet over the page, from an edge of a small screen: one even frame, and a cast on every side) |
| `bank` | the keys that work a screen as one strip, a hairline between two, `--bank-h` high, level with the glass beside it in a `socket`; what is no key in it (a fader, a folder's list) has the same face | — |
| `slot` | a milled well: inputs, readouts, code; rings green on focus (a code block that scrolls takes focus) | `slot-pill` (fully round), `slot-xs` (shallow, small radius) |
| `carved` | the slot's shadow alone, for a tinted well | — |
| `field` | a text field: a shallow well with room for its text, on an input, a textarea or a select; a faint placeholder, and a green ring on focus | — |
| `bar` | the header: opaque, with a seam below and, from `lg`, a lit top edge. Its ground goes on above it, so that nothing shows behind a phone's status bar | — |
| `seam` | the footer's cut | — |
| `rule-carved` | a machined groove under a heading: a hairline with a lit lip below (the prose h2) | — |
| `code-plate` | a code block's filename plate, of the screen's own colour | — |
| `k` | a key: 40px, mono uppercase lettering; down when `:active`, `.k-down`, `aria-pressed` or `aria-current` (then lettered green, or in its signal's ink: `--k-ink-current`) | `k-nav` (36px, and a finger's reach 5px past it on both sides), `k-xs` (28px), `k-cap` (a square with one sign on it: a shortcut, the lens in the search), `k-name` (a name as its owner writes it, after its picture), `k-lcd` (a key on a screen, moulded of its light: a tint of the glyphs' colour, brighter at its top, with the corners, the edges and the lettering of any key; pressed, the whole of it is lit and the label is cut out), `k-flat` (lettering with no key around it, sunk in the plate when current: a place to go), `k-go` (lit green, the one primary, and on a screen the one answer it expects, in the screen's own colour), `k-warn`, `k-err` |
| `keycap` | a key as large as a card, moulded in its group's colour (`hue-*`): a service on the homepage. Nothing on it is lit, so it is no screen, and no scan line runs over it | — |
| `place` | an entry in a list of places, the docs' tabs and sidebar: lettering a hair off the plate, which comes up around it under the pointer. It is drawn on the `::before` Nuxt UI's links have | `place-at` (the one the reader is in: a recess) |
| `tab` | a tab standing on the well it fills. The open one is one piece with the well: one floor, one rim, and a curve where the two meet. It is a radio's label, so it takes the arrow keys and answers before the page is alive | on what holds both, `tabbed` (a floor nothing shows through, so the two can overlap); `--tab-h`, `--tab-px`, `--tab-fs` |
| `led` | an LED: a dome lit from above, a thin ring of its own colour, deeper, and no halo | `led-ok`, `led-warn`, `led-err`, `led-off`, `led-lg`, `led-pulse`, `led-square` (a second meaning's shape) |
| `strip` | a tritium strip, lying flat: a 3px tube, white along its middle and deeper at both walls. Every lit line of the chrome is one, and each lies on an edge: beside the section in the contents, under an h2, at the edge of a callout | `strip-v` (standing), `strip-ok`, `strip-warn`, `strip-err` |
| `lcd` | a display in a socket cut in the face around it, its glass convex and scanned, lit by night and by day; its corner follows the face's `--gap`; anything on it that is not a glyph is lit green, or takes `--lcd-ink` when it is a sentence to read | `lcd-warn` (the amber glass, for what waits for a person), `lcd-page` (code: a paler green glass by day, with its pixels drawn, in one thin line; it scrolls sideways), `lcd-mark` (the house mark: a matrix as small as a key, a pixel to a unit of the chest), `lcd-cast` (the widest glow at night, on the first screen only), `lcd-line` (one thin line in place of the socket), `lcd-bare` (no socket, edge to edge: the homepage's last block) |
| `socket` | one recess for a screen and what belongs to it: an `lcd` and a `bank`, or two of either, level, with `--socket` (8px) of its floor around them and `--split` (half of it) between them. The corners where they meet are `--joint`; pieces side by side say which side meets (`--top`, `--end`, `--bottom`, `--start`). A hue is set on it, and a signal on it and on the glass | `socket-line` (the homepage's: a 1px `--frame` round the pieces and between them, in place of the recess) |
| `lcd-row` | one line of the LCD | — |
| `dots` | the unlit dots of a matrix display, `--dot` apart | — |
| `px` | Handjet glyphs in each signal's `--glyph`, which glow. Never code or a small figure: its zero reads as an eight | the LED signals (`px led-warn`), `px-big` (from 24px up, in the brighter green), `px-soft` (large too, a tone lighter: a command under a title), `px-ghost` (a segment that is not lit, never words) |
| `pxled` | a square pixel LED | the LED signals |
| `series` | a few names on one line, a lit pixel between two of them and never at the start of a wrapped line | — |
| `caret` | a prompt's cursor: five blinks, then lit | — |
| `power-on` | a screen's content coming on, once, `--on` after the load | — |
| `flip` | a checkbox (`role="switch"`) as a metal switch, lit while on | the LED signals |
| `fader` | a range input as a mixer's fader, lit behind its cap up to `--level` (0 to 1). The cap is held, not pressed: it never sinks | the LED signals |
| `lines` | around a code block: its lines numbered, and the one marked `data-lit` lit | — |
| `cap` | a maker's logo as a key cap in its own colour (`--cap`), in a socket, as high as any key | — |
| `hue-green` | the light of a group of services, set as an LED class sets a signal's | `hue-cyan`, `hue-orange`, `hue-pink`, and `hue-red` for what went wrong |
| `lcd-hue` | a display whose glass is the hue set on it | — |
| `sail` | a drawing that crosses its screen, a dot at a time, over and over; a key beside it holds it while it is down, and it stands still under reduced motion | — |
| `swell` | a row of the sea under it, running back by `--run` in `--dots` steps every `--swell` | — |
| `trace` | a signal that runs along an SVG wire once (`pathLength="1"`) | — |
| `menu` | with `lcd`, a list that opens as a screen: near-white glass by day, its rows come on one by one, and light under the pointer | — |
| `bay` | a section of the homepage: the site's column, its margins and the distance between its parts (§8) | — |
| `groove` | the light between two sections, which runs out from its middle as the next one scrolls in and dies away at both ends, glow and all. By day it is a cut a pixel deep with a white lip, and only its middle has a breath of green | — |
| `scene` | a screen that holds the window while the reader scrolls through what it says: it stands still, and the way down the page picks its lines one after another. On a window large enough, and never under reduced motion; elsewhere it is a screen with keys | — |
| `relay` | the lines of a title that says what to do, step after step: each lights as the reader comes to it (`--screen`); `--nth` is its place | — |
| `stand` | a screen that comes into view: it lies on its back and stands up as the page brings it, and leans away as it leaves at the top. It names its own timeline `--screen`, for what moves on it | — |
| `sprout` | wires on a screen that stands up: they grow from their root to their top (`--screen`) | — |
| `deal` | cards of a row, turned face up one after another: `--nth` is the card's place in it | — |
| `recede` | the first screen, which leans back and dims as the page leaves it | — |
| `digit` | a number on a small screen of its own: a step of a walkthrough | — |

The relief parts are in §7. The components wrap the parts that take props:

| Component | Part | Props |
| --- | --- | --- |
| `<Led>` | `led` | `tone`, `size`, `shape`, `pulse`, `label` (its accessible name; decorative without) |
| `<Strip>` | `strip` | `tone`, `vertical` |
| `<Key>` | `k` | `to` (a link) or a button's `type`; `size`, `signal`, `pressed` (a button's toggle state; a link's `aria-current="true"`), `disabled` (a link loses its `href`), `loading` (disabled and busy, with a spinner), `code` (a label that is code or an id keeps its case), `wrap` (a long label wraps inside the key) |
| `<Lcd>` | `lcd` | `label`, `live` |
| `<CopyKey>` | `k` | `text`, `name` (what it copies). The one way to copy: a square key at the end of the well that holds the text, one `--gap` from its edges, with two sheets in pixels that turn into a tick. Under the tick it stays down and cannot be pressed, as every copy button |

**A control looks like what it does.** A key is for doing something here, so it
is drawn as the thing it works: a digit is a keypad key, a passkey a
fingerprint reader, playing a job a transport key, sending a round key in the
field it sends. A place to go is lettering (`k-flat`) or a link, a choice that
holds is a well (`slot`), and a reading is a screen (`lcd`).

**In Nuxt UI slot strings** a part replaces the component's own background,
ring, shadow, and border and radius on every side and corner, and a relief
part its text colour and shadow: `app.config.ts` gives the parts
tailwind-merge class groups that conflict with what they draw, so the part
named last wins instead of losing to the stylesheet's order. It replaces only
the classes named before it: tailwind-variants appends a component's variant
classes after an app.config `base`, so a part that has to replace them goes in
the variant. A face or a well that takes the component's border away draws its
own focus ring (`--focus`, which clears 3:1 on every ground). `carved` and
`seam` draw only an edge and keep a tinted background. The design-parts test
keeps the groups equal to the parts declared; the design-merge test holds the
border and radius lists to tailwind-merge's own groups.

**Dynamic classes** are spelled out in full (`{ ok: 'led-ok', … }`), so
Tailwind's scan finds every part it must emit.

---

## 7. Relief

| Part | Use | Ink |
| --- | --- | --- |
| `emb` | a page's or a section's title, a letter cast in metal: a face that darkens toward its foot, a crisp lit rim along its top, a dark foot where it turns away, all in `em` and in whole pixels, and at night one short soft shade under it. By day a title is deep green, as the letters on the first screen are | `--emb-hi` to `--emb-lo` |
| `emb-hue` | with `emb`, a title in the colour of the screen it belongs to (`hue-*`): the words under a screen, a group of services. Its rim and its foot are of that colour too | `--c` |
| `emb-sm` | the same relief in one ink, for a title that carries more than letters (a rule, a link, code) or is small: h2 to h4, the wordmark, a panel. Under 18px a title has its ink alone (`text-(--emb-ink)`): a group in the sidebar, the head of the contents | `--emb-ink` |
| `engr` | an engraved label at any size | `--engrave-ink-sm` (4.5:1) |
| `engr-lt` | the same cut in a brighter ink | `--ink-dim` |
| `stamp` | the uppercase mono label | `--ink-dim` |

- **A text-shadow never counts toward contrast.** Each relief part sets an ink
  that clears its bar on its own, re-derived on faces and in wells.
- What makes a letter stand up is one light: its rim is on top and its foot
  below, each a thin band with no blur. A line drawn all round a letter, or a
  flat copy of it a few pixels down, makes it fatter and no higher.
- The lettering of a tab, an entry of the sidebar and a place in the header has
  the least of it, and only at night (`--emboss-sm`): under a pixel of light over
  it and of shade below. By day it is ink on the page and nothing else.
- `emb` paints its face through the text (`background-clip`), one line (`lh`)
  tall, so a title that wraps is lit line by line; its shadows are
  `drop-shadow`s, because a text-shadow would lie over the face.
- **`prefers-contrast: more`** (and `?qa=contrast`) strips every relief part to
  plain `--ink` with no shadow. Apply relief through the parts only: a
  hand-written `text-shadow` in scoped CSS out-specifies the switch.

---

## 8. Space

How far apart two things stand says how much they have to do with each other.
There are five distances (tokens.css), and nothing in between:

| Token | On a phone, on a desktop | Parts |
| --- | --- | --- |
| `--space-near` | 12px | a title and its line, a control and its label |
| `--space-part` | 24px, 36px | the parts of one thing: a screen and the words about it, a table and its note |
| `--space-head` | 32px, 68px | a section's heading and what it heads |
| `--space-item` | 52px, 88px | two things in one section |
| `--space-bay` | 68px, 108px | a section's own edge, over and under the line of light |

Side by side there are two, and they are kept close, so a row of screens is as
far from the edge of a tablet as from its neighbour:

| Token | On a phone, a tablet, a desktop | Parts |
| --- | --- | --- |
| `--gutter` | 16px, 37px, 32px and the window's own margin | the page's margin: the header, the hero, a `bay`, its `groove` |
| `--space-col` | 24px, 37px, 64px | two columns |

- Inside a thing the gaps are always smaller than the gap to the next one. A
  heading is the first test of it: on a phone it stands 32px over its own
  content and 136px under the section before.
  When a block feels dense, move its neighbours away before shrinking it.
- Distance comes before a frame. A border, a card or a `socket` is for the
  parts of one device, never for telling two features apart.
- One large thing to a group. A title, a command and a list of names at one
  size compete; the hero's title is about three times its command.
- **The homepage sells, and the docs explain.** A block of it says one thing in
  one large figure or sight, with a sentence under it. Lists and tables are
  the docs', and the block's title leads there. The doctor's terminal is the one
  transcript, because what it prints is the feature, and every line of it is what
  the command prints (`shared/console.ts`).
- **The first screen says how to start, and a new app comes first.** One command
  makes it from the starter, in the reader's own package manager. A tab beside it
  has the line for an app that is there already, and the third the prompt for an
  agent (`home/Install.vue`). The three share one well, so the screen has one field
  and one key that copies. From a tablet up the command is one line, whichever
  manager writes it: its size comes from its length. On a phone it is one line
  too, and scrolls sideways up to the line before its key, which stays in place.
- Glass needs margins too: 24px on a service's screen, 32px on an instrument's, 72px on
  the hero.
- **No two blocks show the same thing.** Each has one display of its own, drawn
  from what the block says: a keypad that signs in, a rack of light for a
  rollout, a terminal, a wiring diagram. A list of cards with a paragraph on each is
  the docs'.
- **A key on the page says what comes next.** The words under a screen are one
  link, and the key under them names the task. Nothing a reader can press waits
  for a pointer to say so.
- **The last block is not a second hero.** It is one screen from edge to edge of
  the window (`lcd-bare`), with the three steps on it and the ship that leaves.

---

## 9. Chrome map

How the docs chrome maps onto parts, through `app.config.ts` `ui.*` slot
overrides where Nuxt UI has a slot:

| Docus / Nuxt UI slot | Part |
| --- | --- |
| `header.root` | `bar` |
| `pageHeader.title` | `font-display emb` |
| `prose.h1` · `prose.h2` | `emb` · `emb-sm` with a carved rule |
| `prose.h3` · `prose.h4` | `emb-sm` |
| `drawer.content` (a phone's menus) | `unit unit-float`, 10px from every edge of the screen it comes to |
| `prose.pre` | `lcd lcd-page` + `code-plate`: code is on a screen, under a plate of its colour with its file's name |
| `prose.codeGroup` | `code-plate`, the chosen file in a `slot slot-xs` |
| `tabs` | a `slot slot-pill` of keys, the chosen one a `plaque` lettered green |
| `prose.steps` | the step's number is a `digit` |
| `prose.table` | a `unit`, its head stamped into the metal, a cut between rows. On a phone a table of three columns and more has no columns: each row is a card with its first cell on top, and each value has its column's name before it, which `modules/docs-pages.ts` writes on the table |
| `prose.code` | `slot slot-xs` |
| `prose.callout` | `carved`, a `strip` at its edge lit in its own signal |
| `prose.card` · `contentSurround.link` | `plaque` |
| `contentToc.trigger` · `.indicatorActive` | a title's ink · a `strip` beside the part on screen |
| `dropdownMenu.content` · the search palette | `lcd menu`, near-white glass by day. The search is `search-screen` too: its top line is the header's field, a well of green glass |
| `error` | the number an `lcd`, the title `emb`, the way home `k k-go` |
| `contentNavigation` · `navigationMenu` (the docs' tabs) | `place`, the reader's own `place-at` (a group's name is in a title's ink, drawn by the sidebar) |
| `footer.root` | `seam` |

Where a slot is not enough, the site shadows the Docus component
(`test/docs/docus-copies.test.ts` pins each upstream source):

- **The header** has two kinds of control, and they never look alike. What
  **leads somewhere** is lettering (`k-nav k-flat`), sunk in the bar while the
  reader is there or its menu is open. Docs says so for its whole section, and
  Playground for the one page that sets the playground up (`aria-current="true"`). The release line opens a menu of pages and of links out, so it is
  lettering with an arrow, and an amber LED stands before it until it is on npm.
  The search is what a reader fills, so it is a **well**, and the only one in the
  bar (`<SearchField>`). It holds a prompt lettered as the titles are, with a block
  for a cursor, and the prompt types a few words one could ask for: twice as the
  page opens, and for as long as a pointer rests on it. The lens is
  lettered on it, and at its end stands a small key (`k-cap`) with what opens the
  search: `⌘K`, then `/`, turning with each word the prompt types. The dialog's own
  prompt types the same words. A phone has room for the
  lens and one word, and a finger's 44px to press. The mark is a small screen
  (`<Mark>`): a frame, lit glass, and the lines of a matrix over all of it, so the
  chest is something the screen shows, with clear glass on every side. The name
  beside it is as dark by day as the first screen's title. The package manager (`<PmMenu>`) is a plain key
  (`k k-nav`) with its picture, its name and a select's pair of arrows, lower than
  the search and a quarter of its width at most: a setting
  one changes once is never as loud as the page's own way in. It changes every
  command on the site, so no command has tabs of its own. The site writes `pnpm`
  until the reader picks another, and the list opens with `pnpm`, `upm` and `npm`
  (`shared/pm.ts`).
  The two are one height, 36px, at every width, and a finger's reach goes 5px
  past their edges on both sides: a slim bar keeps the page the loud part. The switch of the sounds
  (`<SoundSwitch>`, §10) holds nothing to read, so beside them it is its icon
  alone, as GitHub is its mark; below `lg` the drawer has both. The menus open
  as lit screens, from the control that opened them, and a press before the page
  is alive opens them too (`shared/early-press.ts` keeps it until then). The six tabs below are sunk
  as the places are. GitHub is its mark. There is no light/dark toggle. Below `lg` a
  drawer carries all of it above the six tabs, with the package manager as one
  line that opens its list; the menu toggle folds its three
  bars in CSS. The wordmark stands beside the mark at every width.
- **The page header** carries the trail, a `stamp` chip for the page's kind
  and an amber-lit Experimental chip, then the `k k-xs` keys: API, Source and
  Copy page.
- **The sidebar** collapses its groups, with the page's group open; an amber
  light marks where an experimental surface starts, and the tab row and the
  drawer say "Experimental" in words.
- **The aside** ends with the related pages, "Was this helpful?" (`k k-xs`
  keys) and the last-updated date.

**Icons are drawn in pixels**, as the glyphs on the screens are:
[Pixelarticons](https://pixelarticons.com) (`i-pixelarticons-*`), 16 or 18px.
The rest keep a set of their own: a maker's logo is a Simple Icon or the
`brand` set, and a capability's 9 × 9 picture is the site's (`shared/pixels.ts`).
A page's icon says what the page is about, and a card that leads to it has the
same one. A line icon of another set beside these is a foreign part.

Never override `commandPalette.slots.input` or `contentNavigation.slots.*`
without copying Docus's own strings first: defu replaces same-key strings.

---

## 10. Motion

- Everything a reader can press answers the pointer and the press. What has no
  press of its own sinks a pixel and dims (app.css), a panel only sinks, and a
  screen lights up (§5); a switch's knob stretches.
  A fader's cap is taken hold of, so it rises a little and lights a ring.
- Presses are fast: 120–130ms, transform and shadow only (`--press`).
- Transitions use `--transition` (180ms, an ease-out curve).
- An LED breathes (`led-pulse`) beside a thing that runs while the reader looks
  at it, such as a job. One that says a thing is up is steady. Nothing else moves at rest.
- **The scroll moves what it says something about.** Three things on the homepage
  are told by the way down the page: the wiring's screen holds the window while its
  three lines are read, each with what it calls on (`scene`), the wires of the
  package grow to its skills (`sprout`), and the last title's three steps light one after another (`relay`). Beside them
  a screen stands up as it comes (`stand`) and the service cards are dealt
  (`deal`). Words only stand where they are read, and nothing says how far down the
  page one is: the window's own scroll bar does. All but the choice of a line is CSS on a view timeline, off
  the main thread, and goes back as the reader does. A
  browser without one, and a reader who asks for less motion, sees every part
  in its place. An entrance ends low on the screen, before the part is
  where it is read.
- Two things fly from one state of the site into the next
  (`assets/css/flights.css`). The header's search field comes down and opens into the
  dialog, whose top line it is, and goes back: the field is hidden while the
  dialog is there, so there is one search on the page. It is one element moved by
  `transform` and `clip-path`. A service's title on
  the homepage flies into its docs page's, by a view transition, which is for a
  change of page and nothing smaller: it takes a picture of the whole page, and
  Safari stands still for it. A browser without them changes state plainly, and so
  does a reader who asks for less motion.
- A reader who goes back lands where they left (`app/router.options.ts` scrolls
  before the view transition takes its picture of the page).
- Each capability's icon has a motion of its own (`shared/pixel-motion.ts`),
  played once as it comes into view and again under the pointer. The icons
  are the homepage's first screen and its services; an instrument between them draws
  something else.
- `prefers-reduced-motion: reduce` stills every animation and transition
  (app.css).
- Animate `transform` and `opacity`; swap shadow tokens for state rather than
  animating blur.
- A grain is one line in a small tile that repeats (`background-size`), never a
  repeating gradient as tall as its element: the page's had thousands of stops, and
  Safari drew them all again whenever anything on the page changed.

### Sound

**What a reader can press makes a sound**, as it goes down and as it comes back
up, and each kind of control has its own. `shared/key-sounds.ts` says which
makes which, and `plugins/key-sounds.client.ts` listens for the whole site, so
a component does nothing for it but say what it is: its role,
`aria-pressed`, `aria-expanded` or `aria-haspopup`:

| Control | Sound |
| --- | --- |
| `k` | the middle key of a shortwave radio |
| `k-xs`, a copy key | its small key, the highest |
| `k-go` | its big key, the lowest |
| a switch | the pickup switch of a guitar, brighter on than off |
| a tab, one of a few | the selector between two computers |
| what opens or closes something: a menu, the search, a group of the sidebar, the shade around an open panel | the latch of a camera |
| an item of a menu, a result of the search | a knob pushed in |
| a link, and a button with no body | a keyboard touched gently, softer than the rest |
| a `fader`, an arrow key passing the items of a menu | a small key, quieter |

- A field is silent, and so is an instrument that plays by itself: only a reader's own
  press sounds. Passing over a control never does.
- It is quiet, and never the same recording twice in a row.
- The header has the switch (`<SoundSwitch>`), on until the reader turns it
  off. The choice is kept, and while it is off nothing is loaded.
- The file loads when a reader reaches for a control, never with the page.
- The recordings are Josh W. Comeau's
  [Button Sounds](https://buttons.joshwcomeau.com) (MIT).
  `scripts/key-sounds.mjs` cuts them into `public/sounds/keys.mp3`.

---

## 11. QA hooks

- **`/__parts`** (dev only) shows every part in both themes; the design-parts
  test fails when a declared part is not written as a class there or in the
  part components it renders (a tag or a comment does not count).
- **`?qa=dark`, `light`, `contrast`, `reduced`** (comma-separated,
  `plugins/qa.client.ts`) stamp `html.dark` / `html.light` / `html.qa-contrast`
  / `html.qa-reduced` without touching OS settings.
- **Contrast**: `scripts/design-contrast.mjs` and the table in §3.
- **Bundle**: `scripts/check-website-bundle.mjs` fails when a prerendered
  page's initial scripts reach the backend client or motion-v, or pass the
  size ceiling.
- **Build**: `scripts/check-website-css.mjs` fails when the ramps, the tokens
  import, a font's width axis or a fallback face go missing from the built CSS,
  or an element default lands outside the base layer.
- **The ratchet** (`test/docs/design-parts.test.ts`): scoped `<style>` blocks
  and hand-rolled uppercase labels in the site's components only go down; the
  site uses four font families, and no part has the name of a Tailwind utility; the parts files hold nothing but `@utility`
  parts, keyframes and registered properties.
- **Screenshots**: a website PR carries 390 and 1280 px, light and dark.

---

## 13. Do and don't

**Do**

- Build from parts; add a modifier before a new part, and a part before
  scoped CSS.
- Keep one light source across the whole site.
- Change elevation for state; don't invent a shadow per component.
- Put focus rings and glows on top of depth, never instead of it.

**Don't**

- Engrave or emboss a signal, or fill more than a control with one.
- Add a fourth colour: no brand accent, no blue, no violet.
- Overlay flat white for a highlight; pick the colour.
- Reach for a big blurry shadow on resting UI.
- Mix light directions.
