# Design — nuxt-backend.dev

The site is a machine room lit by its own screens: near-black metal, green
lettering on glass, three signals and no brand colour. By day the same room is
pale metal, and its screens read as a calculator's do, dark segments on pale
glass. The type is Anybody, Martian Mono and Handjet. This file is the *why* and the *how*; the values live in code:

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

A screen is the one other light, and in the dark alone: `lcd-cast` spills its
colour on the metal around it.

## 2. Materials

The whole site sits on **one ground**, the homepage, the docs and the
playground alike, and it has two states: the room at night (the reference) and
the room by day. The reader's operating system picks which; there is no toggle.

- **The ground** (`--bg`, painted by `--matte-bg`): near-black, or pale metal
  by day, with one soft light from the top of the page.
- **Faces** are raised off it and sit lighter: `--surface`, `--surface-hi`.
- **Wells** are milled into it and sit darker: `--sink`, with `--seam` the dark
  line between two machined parts. A well is shallow: its lip shades the first
  few pixels, and nothing glows inside it.
- **The LCD** carries what the site shows: at night backlit glass, lit glyphs
  on near-black; by day the same display with its light off, dark segments that
  cast a hair of shadow on pale glass.

Every neutral has the green's hue at almost no chroma, so the metal reads as
one material with the screens and never as a colour of its own. Lighter than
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
- **`-lit`** the lit LED, strip, glyph or fill: the reference value (`#4ade80`,
  `#facc15`, `#f87171`, display-p3 on a screen that shows it:
  `@media (color-gamut: p3)`) in **both** themes, because a light is a light
  whatever the page around it. On the LCD the glass has signals of its own
  (`--lcd-ok` …), which the `lcd` part puts in place of the lamps', so the
  same classes read on it by night and by day;
- **`-press`** the hover fill · **`-soft`** text on a tinted chip · **`-dim`** a
  faint tint *behind* a pill or a row · **`-glow`** the translucent colour of
  the `--glow-*` shadows · **`-on`** lettering on a filled control.

Light versus dark is the *ramp*, not a second palette. Dark text runs each
ramp's **400** step, which *is* the lit signal. Light text runs **500**: a lit
signal on a light ground is far below 4.5:1 (the reference yellow is 1.1:1),
so light pages read the same hue deep enough to be text. At the yellow's hue
that is olive (`#6d5600`), kept on review over the old amber. Nuxt UI binds its
aliases to the same steps (500 light, 400 dark), so the docs chrome and the
playground show one signal. "amber" is the ramp that carries the yellow, named
for the alias it backs.

| Token | Light | Dark |
| --- | --- | --- |
| `--bg` · `--surface` · `--surface-hi` · `--sink` · `--seam` | `#eef1ee` · `#f9fbf9` · `#ffffff` · `#dfe5e0` · `#bcc5bf` | `#0c100e` · `#181e1b` · `#212824` · `#070a08` · `#040605` |
| `--ink` · `--ink-dim` · `--ink-faint` | `#171d19` · `#525c55` · `#59635c` | `#e7ece8` · `#a3ada6` · `#929c95` |
| `--lcd-ground` · `--lcd-ok` · `--lcd-warn` · `--lcd-ink` | `#c5d3bf` · `#0d4420` · `#5a3a00` · `#1c3324` | `#111a14` · `#4ade80` · `#facc15` · `#cdf5da` |
| `--ok` · `--warn` · `--err` | `#116632` · `#6d5600` · `#a1302d` (500) | `#4ade80` · `#facc15` · `#f87171` (400) |
| `--on-ok` · `--on-warn` · `--on-err` | `#fff` | `#052912` · `#1a1200` · `#1c0707` |
| `--trim` (never text) | `#98a39b` | `#59635c` |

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
lies over the text too, in sRGB and on a P3 screen. A focus ring is a UI
component: 3:1 (WCAG 1.4.11). Every pair, measured on the declared values by
`scripts/design-contrast.mjs` (`test/docs/design-tokens.test.ts` fails when one
drops below its bar, when this table is stale, or when a `:root` property that
reads a per-ground ink is not re-declared in every block; `pnpm generate`
rewrites the table):

<!-- contrast:start -->
| Ink | On | Light | Dark | Bar |
| --- | --- | --- | --- | --- |
| `--ink` | ground | 15.05:1 | 13.91:1 | 4.5:1 |
| `--ink` | raised | 15.15:1 | 12.06:1 | 4.5:1 |
| `--ink` | well | 13.39:1 | 16.63:1 | 4.5:1 |
| `--ink-dim` | ground | 6.11:1 | 7.20:1 | 4.5:1 |
| `--ink-dim` | raised | 6.15:1 | 6.69:1 | 4.5:1 |
| `--ink-dim` | well | 5.97:1 | 8.60:1 | 4.5:1 |
| `--ink-faint` | ground | 5.49:1 | 5.87:1 | 4.5:1 |
| `--ink-faint` | raised | 5.52:1 | 5.81:1 | 4.5:1 |
| `--ink-faint` | well | 5.44:1 | 6.76:1 | 4.5:1 |
| `--ok` | ground | 6.21:1 | 9.55:1 | 4.5:1 |
| `--ok` | raised | 6.26:1 | 8.28:1 | 4.5:1 |
| `--ok` | well | 5.53:1 | 11.41:1 | 4.5:1 |
| `--warn` | ground | 6.19:1 | 10.87:1 | 4.5:1 |
| `--warn` | raised | 6.23:1 | 9.42:1 | 4.5:1 |
| `--warn` | well | 5.51:1 | 12.99:1 | 4.5:1 |
| `--err` | ground | 6.20:1 | 6.02:1 | 4.5:1 |
| `--err` | raised | 6.24:1 | 7.60:1 | 4.5:1 |
| `--err` | well | 5.52:1 | 7.19:1 | 4.5:1 |
| `--engrave-ink-sm` | ground | 5.49:1 | 5.87:1 | 4.5:1 |
| `--engrave-ink-sm` | raised | 5.52:1 | 5.81:1 | 4.5:1 |
| `--engrave-ink-sm` | well | 5.44:1 | 6.76:1 | 4.5:1 |
| `--emb-ink` | ground | 15.05:1 | 14.82:1 | 4.5:1 (raised titles) |
| `--emb-ink` | raised | 15.15:1 | 12.85:1 | 4.5:1 (raised titles) |
| `--emb-hi` | ground | 8.38:1 | 16.64:1 | 4.5:1 (raised titles) |
| `--emb-hi` | raised | 8.44:1 | 14.43:1 | 4.5:1 (raised titles) |
| `--emb-lo` | ground | 15.93:1 | 9.04:1 | 4.5:1 (raised titles) |
| `--emb-lo` | raised | 16.04:1 | 7.84:1 | 4.5:1 (raised titles) |
| `--focus` | ground | 6.21:1 | 9.55:1 | 3:1 (focus ring) |
| `--focus` | raised | 6.26:1 | 8.28:1 | 3:1 (focus ring) |
| `--focus` | well | 5.53:1 | 11.41:1 | 3:1 (focus ring) |
| `--key-ink` | `--key-hi`, `--key-mid`, `--key-lo` | 11.60:1 | 8.49:1 | 4.5:1 |
| `--key-ink` | `--key-down-hi`, `--key-down-lo` | 9.82:1 | 13.37:1 | 4.5:1 |
| `--ok` | `--key-down-hi`, `--key-down-lo` | 4.86:1 | 10.11:1 | 4.5:1 |
| `--key-warn-ink` | `--key-hi`, `--key-mid`, `--key-lo`, `--key-down-hi`, `--key-down-lo` | 6.01:1 | 8.99:1 | 4.5:1 |
| `--key-err-ink` | `--key-hi`, `--key-mid`, `--key-lo`, `--key-down-hi`, `--key-down-lo` | 5.99:1 | 5.90:1 | 4.5:1 |
| `--go-ink` | `--go-hi`, `--go-lo`, `--ok-lit` | 6.07:1 | 6.07:1 | 4.5:1 |
| `--go-ink` | `--go-down-hi`, `--go-down-lo` | 4.60:1 | 4.60:1 | 4.5:1 |
| `--on-ok` | `--ok` | 7.07:1 | 9.04:1 | 4.5:1 |
| `--on-warn` | `--warn` | 7.04:1 | 12.13:1 | 4.5:1 |
| `--on-err` | `--err` | 7.06:1 | 7.01:1 | 4.5:1 |
| `--lcd-ok` | `--lcd-lit`, `--lcd-ground`, `--lcd-foot` under `--lcd-sheen` | 5.65:1 | 7.57:1 | 4.5:1 |
| `--lcd-warn` | `--lcd-lit`, `--lcd-ground`, `--lcd-foot` under `--lcd-sheen` | 5.17:1 | 8.57:1 | 4.5:1 |
| `--lcd-err` | `--lcd-lit`, `--lcd-ground`, `--lcd-foot` under `--lcd-sheen` | 5.05:1 | 7.01:1 | 4.5:1 |
| `--lcd-ink` | `--lcd-lit`, `--lcd-ground`, `--lcd-foot` under `--lcd-sheen` | 6.71:1 | 10.93:1 | 4.5:1 |
| `--lcd-warn` | `--lcd-amber-lit`, `--lcd-amber-ground`, `--lcd-amber-foot` under `--lcd-sheen` | 5.25:1 | 8.22:1 | 4.5:1 |
| `--lcd-amber-ink` | `--lcd-amber-lit`, `--lcd-amber-ground`, `--lcd-amber-foot` under `--lcd-sheen` | 6.98:1 | 10.50:1 | 4.5:1 |
| `--lcd-on` | `--lcd-ok`, `--lcd-warn` under `--lcd-sheen` | 7.04:1 | 8.07:1 | 4.5:1 |
| `--lcd-ok` (display-p3) | `--lcd-lit`, `--lcd-ground`, `--lcd-foot` under `--lcd-sheen` | 5.65:1 | 9.25:1 | 4.5:1 |
| `--lcd-warn` (display-p3) | `--lcd-lit`, `--lcd-ground`, `--lcd-foot` under `--lcd-sheen` | 5.17:1 | 9.28:1 | 4.5:1 |
<!-- contrast:end -->

The code inks (`shiki-themes.ts`) are measured against their well in the same
test.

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
| **Anybody** | display and prose (`--font-sans`, `--font-display`) | 112 % on h1–h3; 118 % on the wordmark; 100 % in prose |
| **Martian Mono** | code, labels, keys, tables (`--font-mono`) | 87.5 % in code; 100 % in labels and keys |
| **Handjet** | the LCD's glyphs only (`--font-lcd`) | — |

These three are the only families on the site (the design-parts test holds
it). @nuxt/fonts self-hosts them with their width axis; `check-website-css`
fails the build when the axis goes missing. The widths of h1–h3 and of code
are element defaults in Tailwind's base layer (app.css), so a part or a
utility that sets its own width wins: `stamp` and `k` at 100 %, the wordmark's
118 %.

While a face loads, each stack falls back on a metric-matched local face: a
system face scaled to the web font's average glyph width at that width and
weight (on capitals for the uppercase 118 %), with the web font's ascent and descent, so a line keeps its length and
its height and the page does not reflow when the font lands. app.css writes
`Anybody Fallback` and `Martian Mono Fallback`, one face per width the site
sets and per weight band (@nuxt/fonts writes none for a global family);
@nuxt/fonts writes Handjet's. `check-website-css` fails the build when one goes
missing.

- Prose: Anybody 400/500, sentence case, about 68 characters to a line.
- Headings h1–h3: sentence case (`pnpm docs:style`), Anybody wide.
- **Uppercase is for labels only**: `stamp`, keys, LCD lines. One recipe, the
  `stamp` part, so a label never gets hand-rolled tracking.
- Inline code may break anywhere: Martian Mono is wide enough that a long name
  would push a phone page sideways.

---

## 5. Depth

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
| `--key-shadow` · `--key-shadow-down` | a key at rest and pressed |
| `--unit-shadow` · `--unit-bevel` | the console slab and its rim |

Shades are a near-black of the ground's own hue (`rgb(20 36 26)`) by day and
black at night, so a shadow never greys the hue it falls on.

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
| `unit` | the console slab, with a bevelled rim | — |
| `slot` | a milled well: inputs, readouts, code; rings green on focus (a code block that scrolls takes focus) | `slot-pill` (fully round), `slot-xs` (shallow, small radius) |
| `carved` | the slot's shadow alone, for a tinted well | — |
| `field` | a text field: a shallow well with room for its text, on an input, a textarea or a select; a faint placeholder, and a green ring on focus | — |
| `bar` | the header: opaque, a lit top edge, a seam below | — |
| `seam` | the footer's cut | — |
| `rule-carved` | a machined groove under a heading: a hairline with a lit lip below (the prose h2) | — |
| `code-plate` | a code block's filename plate | — |
| `k` | a key: 40px, mono uppercase lettering; down when `:active`, `.k-down`, `aria-pressed` or `aria-current` (then lettered green, or in its signal's ink: `--k-ink-current`) | `k-nav` (34px, 44px on touch), `k-xs` (28px), `k-flat` (lettering with no key around it, underlit when current: a place to go), `k-soft` (a key drawn on a display, in its light), `k-go` (lit green, the one primary), `k-warn`, `k-err` |
| `led` | an LED | `led-ok`, `led-warn`, `led-err`, `led-off`, `led-lg`, `led-pulse`, `led-square` (a second meaning's shape) |
| `strip` | a tritium strip, lying flat | `strip-v` (standing), `strip-ok`, `strip-warn`, `strip-err` |
| `lcd` | a display in a thin bezel, with scanlines: backlit at night, pale glass by day; anything on it that is not a glyph is lit green, or takes `--lcd-ink` when it is a sentence to read | `lcd-warn` (the amber glass, for what is experimental), `lcd-cast` (at night it lights the metal around it), `lcd-bare` (no bezel, edge to edge) |
| `lcd-row` | one line of the LCD | — |
| `lcd-item` | a row on the glass that is a link or a button: it inverts under the pointer and on focus | — |
| `dots` | the unlit dots of a matrix display, `--dot` apart | — |
| `px` | Handjet glyphs in each signal's `--glyph`: lit at night, dark segments by day | the LED signals (`px led-warn`), `px-ghost` (a segment that is not lit, never words) |
| `pxled` | a square pixel LED | the LED signals |
| `caret` | a prompt's cursor: five blinks, then lit | — |
| `power-on` | a screen's content coming on, once, `--on` after the load | — |
| `flip` | a checkbox (`role="switch"`) as a metal switch, lit while on | the LED signals |
| `fader` | a range input as a mixer's fader, lit behind the key up to `--level` (0 to 1) | the LED signals |
| `lines` | around a code block: its lines numbered, and the one marked `data-lit` lit | — |
| `sail` | a drawing that crosses its screen as the page scrolls it in, from `--from` | — |

The relief parts are in §7. The components wrap the parts that take props:

| Component | Part | Props |
| --- | --- | --- |
| `<Led>` | `led` | `tone`, `size`, `shape`, `pulse`, `label` (its accessible name; decorative without) |
| `<Strip>` | `strip` | `tone`, `vertical` |
| `<Key>` | `k` | `to` (a link) or a button's `type`; `size`, `signal`, `pressed` (a button's toggle state; a link's `aria-current="true"`), `disabled` (a link loses its `href`), `loading` (disabled and busy, with a spinner), `code` (a label that is code or an id keeps its case), `wrap` (a long label wraps inside the key) |
| `<Lcd>` | `lcd` | `label`, `live` |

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
| `emb` | a page's or a section's title, raised off the metal: a face that darkens toward its foot, a wall and a cast, all in `em` | `--emb-hi` to `--emb-lo` |
| `emb-sm` | a small title: one ink, with a wall a pixel deep | `--emb-ink` |
| `engr` | an engraved label at any size | `--engrave-ink-sm` (4.5:1) |
| `engr-lt` | the same cut in a brighter ink | `--ink-dim` |
| `stamp` | the uppercase mono label | `--ink-dim` |

- **A text-shadow never counts toward contrast.** Each relief part sets an ink
  that clears its bar on its own, re-derived on faces and in wells.
- `emb` paints its face through the text (`background-clip`), one line (`lh`)
  tall, so a title that wraps is lit line by line; its shadows are
  `drop-shadow`s, because a text-shadow would lie over the face.
- **`prefers-contrast: more`** (and `?qa=contrast`) strips every relief part to
  plain `--ink` with no shadow. Apply relief through the parts only: a
  hand-written `text-shadow` in scoped CSS out-specifies the switch.

---

## 8. Chrome map

How the docs chrome maps onto parts, through `app.config.ts` `ui.*` slot
overrides where Nuxt UI has a slot:

| Docus / Nuxt UI slot | Part |
| --- | --- |
| `header.root` | `bar` |
| `contentSearchButton.base` | `slot slot-pill` (the header's own is an `lcd`) |
| `pageHeader.title` | `font-display emb` |
| `prose.h1` · `prose.h2` | `emb` · `emb-sm` with a carved rule |
| `prose.pre` | `slot` + `code-plate` |
| `prose.code` | `slot slot-xs` |
| `prose.callout` | `carved` |
| `prose.card` · `contentSurround.link` | `plaque` |
| `contentToc.trigger` | `engr` |
| `contentNavigation` | a `slot slot-pill` active entry (a group's name is a `stamp`, drawn by the sidebar) |
| `footer.root` | `seam` |

Where a slot is not enough, the site shadows the Docus component
(`test/docs/docus-copies.test.ts` pins each upstream source):

- **The header** gives each kind of thing its own look. The places, Docs and
  Playground, are lettering (`k-nav k-flat`), underlit while the reader is
  anywhere in their section (`aria-current="true"`); Playground carries its LED
  (`ok` when the playground's deployment answers, `err` when it does not,
  `off` until it is known). The search is a screen with a prompt on it. The
  package manager is a well that holds the reader's choice (`<PmMenu>`), and it
  changes every command on the site. The release line is a readout, amber until
  it is on npm. GitHub is its mark. There is no light/dark toggle. Below `lg` a
  drawer carries all of it above the six tabs; the menu toggle folds its three
  bars in CSS.
- **The page header** carries the trail, a `stamp` chip for the page's kind
  and an amber-lit Experimental chip, then the `k k-xs` keys: Try live
  (with the playground's LED), API, Source and Copy page.
- **The sidebar** collapses its groups, with the page's group open; an amber
  light marks where an experimental surface starts, and the tab row and the
  drawer say "Experimental" in words.
- **The aside** ends with the related pages, "Was this helpful?" (`k k-xs`
  keys) and the last-updated date.

Never override `commandPalette.slots.input` or `contentNavigation.slots.*`
without copying Docus's own strings first: defu replaces same-key strings.

**A live demo** in the docs (a `::demo-*` block) is a `<DemoBlock>`: a
`plaque` whose header is a `stamp` with an LED and the word for the demo's
state (Ready, unlit; Connecting, amber; Live, green and breathing; Offline,
red; Out of date, red; No backend, unlit), the demo's title and its call in
a `slot slot-xs`. Below them, what it shows, then the live part, or until
it is there a `slot` that says what will happen, with one key that starts
the demo (GO), tries again, or reloads a page older than the site. The live
part's own lights use the same words and colours. The footer names the deployment it runs against and leads to its
playground page. The live part is built like a playground page: `<Key>`,
`<Led>`, `<Lcd>`, `field` inputs and `<StateReadout>` for what a
composable returns.

**The playground** is Panels, the app the tutorial builds, copied from
`templates/panels` (`scripts/sync-panels.mjs`) and mounted under
`/playground`. Its shell is the template's own layout (`layouts/panels.vue`,
the packaged `<AppShell>`), with no Docus chrome, and its pages are the
template's bytes. Their look is the site's: `assets/css/panels.css` gives each
rule of the template's stylesheet the site's tokens, makes the landing page a
screen and the shell's header a `bar`, all under the shell's own attribute. The
sign-in and offline cards are the site's too: a `plaque` with the nameplate and
an `emb` title.

---

## 9. The docs demos

The packaged components read `--bk-*` tokens (the customization ladder's second
rung). Inside `.bk-depth` and the playground's shell, app.css maps them onto the site's tokens
(`--bk-accent: var(--ok)` …), so the packaged components in a docs demo and in
the playground wear the site's palette.

The demos' live parts are built on the parts, with no CSS of their own:
`StateReadout` and `SandboxInbox` are slots, `StatusPill` a
`slot slot-pill`, a text input a `field`, every label a `stamp`, every action
a `<Key>` and every status light an `<Led>` beside the words for its state,
so a state is never told by colour alone. A block lights one GO key at most,
on its main action. A `<LabField>` labels one control by `for` and `id`; a
row of keys is `as="div"`, a group the stamp names, so a label never wraps a
key.

---

## 10. Motion

- Presses are fast: 120–130ms, transform and shadow only (`--press`).
- Transitions use `--transition` (180ms, an ease-out curve).
- A live LED breathes (`led-pulse`); nothing else moves at rest.
- `prefers-reduced-motion: reduce` stills every animation and transition
  (app.css).
- Animate `transform` and `opacity`; swap shadow tokens for state rather than
  animating blur.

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
  size ceiling; when the docs pages with a live demo are not exactly the
  `demo: true` ones; and when a demo loads more than its own ceiling once it
  starts.
- **Build**: `scripts/check-website-css.mjs` fails when the ramps, the tokens
  import, a font's width axis or a fallback face go missing from the built CSS,
  or an element default lands outside the base layer.
- **The ratchet** (`test/docs/design-parts.test.ts`): scoped `<style>` blocks
  and hand-rolled uppercase labels in the site's components only go down; the
  site uses three font families; the parts files hold nothing but `@utility`
  parts, keyframes and registered properties.
- **Screenshots**: a website PR carries 390 and 1280 px, light and dark.

---

## 12. Do and don't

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
