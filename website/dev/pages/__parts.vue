<script setup lang="ts">
/**
 * Every part of the vocabulary on one page (design.md §Parts), served by
 * `nuxt dev` only: nuxt.config.ts ignores this file in production builds.
 * Pick the theme with `?qa=dark` or `?qa=light`, and
 * check `?qa=contrast` for the relief kill-switch. test/docs/design-parts.test.ts
 * fails when a part is declared but missing here.
 */
definePageMeta({ layout: false, header: false, footer: false })
useSeoMeta({ title: 'Parts', robots: 'noindex, nofollow' })

const pressed = ref(true)
const flipped = ref(true)
const level = ref(40)
/** The greys, light to dark by day: one hue, so any two can stand side by side. */
const GREYS = ['--surface', '--bg', '--sink', '--key-wall', '--seam', '--trim', '--ink-faint', '--ink-dim', '--emb-ink', '--ink']
/** What a part can be made of. Each has its own six colours of relief, and the recipes are the same. */
const RADII = [
  { token: '--r-xs', of: 'chip, inline code' },
  { token: '--r-sm', of: 'key, bank, field' },
  { token: '--r', of: 'well, menu' },
  { token: '--r-lg', of: 'screen, plate' },
]
const MATERIALS = [
  { name: 'Metal', face: 'bg-(--bg)' },
  { name: 'Green glass', face: 'lcd lcd-bare' },
  { name: 'Orange glass', face: 'lcd lcd-bare lcd-hue hue-orange' },
  { name: 'Cyan glass', face: 'lcd lcd-bare lcd-hue hue-cyan' },
] as const
const SCREENS = ['hue-green', 'hue-cyan', 'hue-orange', 'hue-pink', 'hue-red'] as const
const CODE = ['import { config } from \'./config.generated\'', 'export * from \'nuxt-backend/api\''] as const
</script>

<template>
  <main class="min-h-dvh px-4 py-10 font-sans text-(--ink) [background:var(--matte-bg)] sm:px-8">
    <div class="mx-auto grid max-w-6xl grid-cols-[minmax(0,1fr)] gap-12">
      <header class="grid gap-3">
        <span class="stamp">nuxt-backend.dev · dev only</span>
        <h1 class="emb font-display text-6xl leading-none">
          Parts
        </h1>
        <p class="max-w-[68ch] text-(--ink-dim)">
          The vocabulary every page is built from: faces, wells, chrome, relief, keys, lights and the LCD. Each is one class; modifiers set what the part reads.
        </p>
      </header>

      <section class="grid gap-8">
        <h2 class="stamp">
          The system
        </h2>
        <ul class="grid grid-cols-5 overflow-clip rounded-(--r) border border-(--seam) lg:grid-cols-10">
          <li
            v-for="grey in GREYS"
            :key="grey"
            class="grid gap-2 bg-(--surface) pb-3 text-center font-mono text-[10px]"
          >
            <span
              class="h-16"
              :style="{ background: `var(${grey})` }"
            />{{ grey }}
          </li>
        </ul>
        <div class="grid gap-6 sm:grid-cols-2 lg:grid-cols-4">
          <div
            v-for="material in MATERIALS"
            :key="material.name"
            class="grid gap-5 rounded-(--r) p-6"
            :class="material.face"
          >
            <p class="text-sm">
              {{ material.name }}
            </p>
            <span class="slot p-3 font-mono text-sm [--slot-r:var(--r-sm)]">−1 · slot</span>
            <div class="bank">
              <span class="p-3 text-center font-mono text-sm">1 · bank</span>
            </div>
            <Key>2 · key</Key>
            <Key pressed>
              2 · down
            </Key>
            <Key signal="go">
              2 · go
            </Key>
          </div>
        </div>
        <div class="grid grid-cols-2 gap-5 lg:grid-cols-5">
          <div
            v-for="hue in SCREENS"
            :key="hue"
            class="socket"
            :class="hue"
          >
            <span class="lcd lcd-hue px p-5 text-xl">{{ hue }}</span>
            <div class="bank">
              <button
                type="button"
                class="k"
              >
                Key
              </button>
            </div>
          </div>
        </div>
        <ul class="grid grid-cols-2 gap-5 lg:grid-cols-4">
          <li
            v-for="radius in RADII"
            :key="radius.token"
            class="grid min-h-20 content-center border border-(--seam) bg-(--surface) px-5 font-mono text-[11px]"
            :style="{ borderRadius: `var(${radius.token})` }"
          >
            <span>{{ radius.token }}</span><span class="text-(--ink-dim)">{{ radius.of }}</span>
          </li>
        </ul>
        <div class="flex flex-wrap items-baseline gap-x-10 gap-y-4">
          <span class="emb font-display text-5xl">Title</span>
          <span class="emb-sm font-display text-2xl">Small title</span>
          <span
            v-for="hue in SCREENS"
            :key="hue"
            :class="hue"
          ><span class="emb emb-hue block font-display text-2xl">A screen's title</span></span>
          <span class="lcd px-5 py-3"><span class="px text-5xl">Glyphs</span></span>
        </div>
      </section>

      <section class="grid gap-4">
        <h2 class="stamp">
          Faces
        </h2>
        <div class="grid gap-6 md:grid-cols-2">
          <div class="plaque grid gap-2 p-6">
            <span class="stamp">plaque</span>
            <p>A raised panel: a card, a surround link.</p>
          </div>
          <a
            href="#faces"
            class="plaque grid gap-2 p-6"
          >
            <span class="stamp">a.plaque</span>
            <span>A link plaque lifts on hover.</span>
          </a>
          <div class="unit grid gap-2 p-6 md:col-span-2">
            <span class="stamp">unit</span>
            <p>The console slab, with a bevelled rim.</p>
          </div>
        </div>
      </section>

      <section class="grid gap-4">
        <h2 class="stamp">
          Wells
        </h2>
        <div class="grid gap-6 md:grid-cols-2">
          <div class="slot grid gap-2 p-5">
            <span class="stamp">slot</span>
            <code>npx nuxt-backend doctor</code>
          </div>
          <div class="slot slot-pill flex items-center gap-3 px-5 py-3">
            <span class="stamp">slot slot-pill</span>
            <span class="text-(--ink-dim)">Search…</span>
          </div>
          <p>
            Inline <code class="slot slot-xs px-1.5 py-0.5">useBilling()</code> in a <code class="slot slot-xs px-1.5 py-0.5">slot slot-xs</code>.
          </p>
          <div class="carved grid gap-2 rounded-[10px] bg-(--warn-dim) p-5">
            <span class="stamp">carved</span>
            <span>A tinted well keeps its own ground.</span>
          </div>
          <label class="grid gap-2">
            <span class="stamp">field</span>
            <input
              class="field"
              placeholder="ada@example.com"
            >
          </label>
        </div>
      </section>

      <section
        id="chrome"
        class="grid gap-4"
      >
        <h2 class="stamp">
          Chrome
        </h2>
        <div class="bar flex items-center justify-between rounded-[10px] px-5 py-3">
          <span class="stamp">bar</span>
          <span class="flex gap-2">
            <Key
              size="nav"
              class="k-flat"
              to="/__parts"
            >k-flat</Key>
            <Key
              size="nav"
              class="k-flat"
              to="/docs"
            >Docs</Key>
          </span>
        </div>
        <SearchField class="w-80" />
        <ul class="flex gap-1">
          <li
            v-for="part in ['place', 'place place-at']"
            :key="part"
          >
            <a
              href="#chrome"
              class="relative isolate block px-3 py-2 font-display text-base/5 before:absolute before:inset-0 before:-z-1 before:rounded-md"
              :class="part === 'place' ? 'place text-(--ink-dim)' : 'place place-at text-(--ok)'"
            >{{ part }}</a>
          </li>
        </ul>
        <div class="min-w-0">
          <div class="code-plate px-4 py-2 text-sm">
            <span class="stamp">code-plate</span>
          </div>
          <pre class="slot m-0 overflow-x-auto rounded-t-none p-4 text-sm"><code>export default defineNuxtConfig({ modules: ['nuxt-backend'] })</code></pre>
        </div>
        <div class="seam px-5 py-4">
          <span class="stamp">seam</span>
        </div>
        <p class="rule-carved emb-sm pb-2 font-display text-xl">
          A heading over a <span class="stamp">rule-carved</span> groove
        </p>
      </section>

      <section class="grid gap-4">
        <h2 class="stamp">
          Relief
        </h2>
        <div class="plaque grid gap-5 p-6">
          <p class="emb text-3xl font-bold">
            emb: a section title
          </p>
          <p class="emb-sm text-xl font-semibold">
            emb-sm: a card title
          </p>
          <p class="engr font-mono text-xs uppercase tracking-[0.14em]">
            engr: an engraved label
          </p>
          <p class="engr-lt font-mono text-xs uppercase tracking-[0.14em]">
            engr-lt: a brighter one
          </p>
          <p class="stamp">
            stamp: the uppercase label
          </p>
        </div>
      </section>

      <section class="grid gap-4">
        <h2 class="stamp">
          Keys
        </h2>
        <div class="plaque grid gap-5 p-6">
          <div class="flex flex-wrap items-center gap-3">
            <Key signal="go">
              Get started
            </Key>
            <Key>Read the docs</Key>
            <Key signal="warn">
              Pause
            </Key>
            <Key signal="err">
              Delete
            </Key>
            <Key disabled>
              Disabled
            </Key>
          </div>
          <div class="flex flex-wrap items-center gap-3">
            <Key
              size="nav"
              to="/__parts"
            >
              Current page
            </Key>
            <Key
              size="nav"
              signal="go"
              to="/__parts"
            >
              Current GO
            </Key>
            <Key
              size="nav"
              signal="err"
              to="/__parts"
            >
              Current err
            </Key>
            <Key
              size="nav"
              to="/docs"
              disabled
            >
              Disabled link
            </Key>
            <Key size="nav">
              Nav key
            </Key>
            <Key
              size="xs"
              :pressed="pressed"
              @click="pressed = !pressed"
            >
              Pressed: {{ pressed ? 'on' : 'off' }}
            </Key>
            <Key
              size="xs"
              signal="go"
            >
              Copy
            </Key>
            <kbd class="k k-xs">⌘ K</kbd>
            <kbd class="k k-cap [--k-h:24px]">⌘</kbd>
            <kbd class="k k-cap k-down [--k-h:24px]">K</kbd>
          </div>
        </div>
        <div class="grid grid-cols-2 gap-5 lg:grid-cols-4">
          <button
            v-for="hue in SCREENS.slice(0, 4)"
            :key="hue"
            type="button"
            class="keycap grid gap-3 p-5 text-start text-sm"
            :class="hue"
          >
            <span class="px text-2xl leading-none">keycap</span>
            What it opens, in the colour of its group
          </button>
        </div>
      </section>

      <section class="grid gap-4">
        <h2 class="stamp">
          Lights
        </h2>
        <div class="plaque grid gap-5 p-6">
          <div class="flex flex-wrap items-center gap-6">
            <span class="flex items-center gap-2"><Led tone="ok" /> <span class="stamp">led-ok</span></span>
            <span class="flex items-center gap-2"><Led tone="warn" /> <span class="stamp">led-warn</span></span>
            <span class="flex items-center gap-2"><Led tone="err" /> <span class="stamp">led-err</span></span>
            <span class="flex items-center gap-2"><Led tone="off" /> <span class="stamp">led-off</span></span>
            <span class="flex items-center gap-2"><Led
              tone="ok"
              size="lg"
              pulse
              label="Live"
            /> <span class="stamp">led-lg led-pulse</span></span>
            <span class="flex items-center gap-2"><span class="led led-warn led-square" /> <span class="stamp">led-square</span></span>
          </div>
          <div class="flex flex-wrap items-center gap-6">
            <Strip
              tone="ok"
              class="h-1.5 w-28"
            />
            <Strip
              tone="warn"
              class="h-1.5 w-28"
            />
            <Strip
              tone="err"
              class="h-1.5 w-28"
            />
            <Strip
              tone="ok"
              vertical
              class="h-12 w-1.5"
            />
          </div>
        </div>
      </section>

      <section class="grid gap-4">
        <h2 class="stamp">
          The LCD
        </h2>
        <Lcd label="doctor output">
          <div class="lcd-row">
            <span class="pxled led-ok" /><span class="px text-xl">auth ......... ok</span>
          </div>
          <div class="lcd-row">
            <span class="pxled led-warn" /><span class="px led-warn text-xl">billing ...... webhook secret unset</span>
          </div>
          <div class="lcd-row">
            <span class="pxled led-err" /><span class="px led-err text-xl">email ........ domain unverified</span>
          </div>
          <div class="mt-4 flex gap-1.5">
            <Key
              size="xs"
              pressed
            >
              down
            </Key>
            <Key size="xs">
              a key on the glass
            </Key>
          </div>
        </Lcd>
      </section>

      <section class="grid gap-4">
        <h2 class="stamp">
          The screens
        </h2>
        <div class="lcd p-6">
          <div class="tabbed grid">
            <fieldset class="flex">
              <legend class="sr-only">
                Tabs on a well
              </legend>
              <label
                v-for="(name, index) in ['tab', 'another tab']"
                :key="name"
                class="tab"
              ><input
                type="radio"
                name="parts-tab"
                class="sr-only"
                :checked="index === 0"
              >{{ name }}</label>
            </fieldset>
            <div class="slot rounded-ss-none! p-5">
              tabbed: the open tab and its well are one piece
            </div>
          </div>
        </div>
        <div class="grid gap-8 md:grid-cols-2">
          <div class="lcd lcd-cast grid gap-4 p-5">
            <p class="relative w-fit text-7xl leading-none">
              <span
                class="px px-ghost"
                aria-hidden="true"
              >888</span><span class="px px-big absolute inset-0 text-end">72</span>
            </p>
            <p class="px px-soft text-2xl">
              A tone under the title
            </p>
            <ul class="series text-(--lcd-ink)">
              <li
                v-for="name in ['A few names', 'on one line', 'a pixel between two']"
                :key="name"
              >
                {{ name }}
              </li>
            </ul>
            <p class="power-on text-xl">
              <span class="px">$ npx nuxt-backend dev</span><span class="caret" />
            </p>
          </div>
          <div class="lcd lcd-warn grid content-between gap-4 p-5">
            <p class="px text-4xl leading-none">
              experimental
            </p>
            <div class="slot flex items-center justify-between p-(--gap) ps-5 font-mono text-xl [--gap:8px] [--slot-r:calc(var(--r-sm)+var(--gap))]">
              npx a-command
              <CopyKey
                text="npx a-command"
                name="command"
              />
            </div>
            <div class="dots h-20" />
            <p class="text-sm text-(--lcd-ink)">
              Reading text on the glass, without a glow.
            </p>
          </div>
        </div>
        <div>
          <div class="code-plate px-4 py-2 text-sm">
            a-file.ts
          </div>
          <pre class="lcd lcd-page [--lcd-r:0_0_var(--r)_var(--r)] px-4 py-3 text-sm text-(--lcd-ink)"><code>A screen read line by line: code, a prompt. A line that is too long for it goes on past the edge, and the screen scrolls sideways.</code></pre>
        </div>
        <div class="socket socket-line">
          <pre class="lcd lcd-page [--lcd-rim:0px]! px-4 py-3 text-sm text-(--lcd-ink)"><code>Code that shares its line</code></pre>
          <p class="lcd px p-4">
            with a screen
          </p>
        </div>
        <span class="lcd lcd-line px p-4">A screen in one line</span>
        <Mark class="lcd-mark" />
        <div class="search-screen lcd menu">
          <p class="search-line flex h-14 items-center px-4 font-display text-2xl text-(--lcd-ok)">
            The search, opened out of its field
          </p>
          <p class="px-4 py-3 text-sm text-(--lcd-ink)">
            What it finds, on the glass of a menu.
          </p>
        </div>
        <div class="lcd lcd-bare p-5">
          <span class="px text-2xl">A screen from edge to edge</span>
        </div>
        <label class="flex items-center gap-3 font-mono text-sm">
          <input
            v-model="flipped"
            type="checkbox"
            role="switch"
            class="flip"
          >
          pause_checkout
        </label>
        <input
          v-model.number="level"
          type="range"
          min="0"
          max="100"
          class="fader max-w-sm"
          aria-label="Share of people"
          :style="{ '--level': level / 100 }"
        >
        <pre class="lines slot p-4 font-mono text-sm"><span
          v-for="(code, index) in CODE"
          :key="code"
          class="line block"
          :line="index + 1"
          :data-lit="index === 1 ? '' : undefined"
        >{{ code }}</span></pre>
        <div class="lcd overflow-hidden p-5">
          <span class="sail pxled block" />
          <span class="swell block h-1 bg-[linear-gradient(90deg,var(--ok-lit)_4px,transparent_0)] bg-[length:var(--run)_100%] [--run:28px]" />
          <svg
            viewBox="0 0 100 10"
            class="h-4 w-full"
            aria-hidden="true"
          ><path
            class="trace stroke-(--ok-lit)"
            d="M0 5H100"
            pathLength="1"
          /></svg>
        </div>
        <span class="digit grid size-8 place-items-center text-xl font-bold">1</span>
        <span class="recede plaque p-4">Leans back as it leaves</span>
        <div class="lcd stand max-w-sm p-5">
          <p>Stands up as it comes into view, and so do its wires.</p>
          <svg
            viewBox="0 0 100 10"
            class="sprout h-4 w-full"
            aria-hidden="true"
          ><path
            class="stroke-(--ok-lit)"
            d="M20 10V0M50 10V0M80 10V0"
          /></svg>
          <div class="mt-4 flex flex-wrap gap-4">
            <button
              type="button"
              class="k k-lcd"
            >
              A key on a screen
            </button>
            <button
              type="button"
              class="k k-go"
            >
              The one to press
            </button>
            <button
              type="button"
              class="k k-lcd"
              aria-pressed="true"
            >
              Down
            </button>
          </div>
        </div>
        <div class="flex gap-4">
          <span
            v-for="(card, nth) in ['Dealt', 'one', 'by one']"
            :key="card"
            class="keycap deal p-4"
            :style="{ '--nth': nth }"
          >{{ card }}</span>
        </div>
        <div class="scene [--after:20svh]">
          <div class="lcd grid gap-1 p-5 text-2xl [view-timeline:--screen]">
            <span
              v-for="(line, nth) in ['Each line lights', 'as the reader', 'comes to it']"
              :key="line"
              class="px relay"
              :style="{ '--nth': nth }"
            >{{ line }}</span>
          </div>
        </div>
        <span class="unit unit-float p-4">A sheet over the page</span>
        <div class="flex flex-wrap gap-3">
          <span class="lcd px lcd-hue hue-green p-4">Access</span>
          <span class="lcd px lcd-hue hue-cyan p-4">Data</span>
          <span class="lcd px lcd-hue hue-orange p-4">Customers</span>
          <span class="lcd px lcd-hue hue-pink p-4">Operations</span>
          <span class="lcd px lcd-hue hue-red p-4">Problems</span>
          <span class="cap size-14 [--cap:#635bff]" />
        </div>
        <div class="socket hue-orange max-w-sm">
          <span class="lcd px lcd-hue p-6">A screen and its keys, level</span>
          <div class="bank [--bank-h:84px]">
            <button
              v-for="name in ['Polar', 'Stripe']"
              :key="name"
              type="button"
              class="k k-name [--k-dir:column] [--k-gap:11px]"
            >
              <Led tone="ok" />{{ name }}
            </button>
          </div>
          <div class="bank grid-flow-row! grid-cols-3">
            <p class="col-span-3 px-5 py-3 text-sm">
              What is no key has the same face.
            </p>
            <button
              v-for="key in ['One', 'Two', 'Off']"
              :key="key"
              type="button"
              class="k"
              :aria-pressed="key === 'Two'"
              :disabled="key === 'Off'"
            >
              {{ key }}
            </button>
          </div>
        </div>
        <div class="lcd max-w-sm p-5">
          <ul class="menu grid">
            <li
              v-for="row in ['A row', 'The row under the pointer']"
              :key="row"
              data-slot="item"
              :data-highlighted="row === 'A row' ? undefined : ''"
              class="relative z-0 p-2 before:absolute before:inset-px before:-z-1 before:rounded-md"
            >
              {{ row }}
            </li>
          </ul>
        </div>
      </section>

      <section class="groove bay">
        <h2 class="emb font-display text-4xl">
          A section's groove, margins and heading
        </h2>
        <p>The rest of it, one item away.</p>
      </section>
    </div>
  </main>
</template>
