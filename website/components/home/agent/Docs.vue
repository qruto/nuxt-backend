<script setup lang="ts">
/**
 * One docs page, two readers. The sheet is the page a person opens; add
 * `.md` to its address and it turns over to the Markdown an agent gets. The
 * side turned away is hidden outright as it passes the edge: WebKit draws the
 * back of a clipped face, mirrored, whatever `backface-visibility` says.
 */
const PAGE = '/docs/build/billing/credits'
const TITLE = 'Sell and spend credits'
const LEAD = 'Charge for what people use: give credits with a plan, sell more in packs, show the balance.'
const CODE = 'meters: { credits: {} }'
/** The same code, as the Markdown has it. */
const SOURCE = `\`\`\`ts\n${CODE}\n\`\`\``
const LISTS = ['/llms.txt', '/llms-full.txt', '/sitemap.md'] as const
const turned = ref(false)
</script>

<template>
  <div class="grid h-full grid-cols-[minmax(0,1fr)] grid-rows-[auto_1fr_auto] gap-4">
    <button
      type="button"
      class="slot flex min-h-11 cursor-pointer items-center gap-0.5 px-4 text-start font-mono text-xs hover:text-(--ok) sm:text-[13px]"
      :aria-pressed="turned"
      aria-label="Read the page as Markdown"
      @click="turned = !turned"
    >
      <span class="min-w-0 truncate">{{ PAGE }}</span><span
        class="rounded px-1 py-0.5 font-semibold transition-colors duration-200"
        :class="turned ? 'bg-(--ok) text-(--on-ok)' : 'text-(--ok)'"
      >.md</span>
      <UIcon
        name="i-lucide-refresh-cw"
        class="ms-auto size-4 shrink-0 transition-transform duration-500"
        :class="{ 'rotate-180': turned }"
      />
    </button>
    <div class="[perspective:1100px]">
      <div
        class="grid h-full min-h-48 grid-cols-[minmax(0,1fr)] transition-transform duration-600 ease-(--ease-out) [transform-style:preserve-3d] *:transition-[visibility] *:delay-100 *:duration-0 *:[backface-visibility:hidden] *:[grid-area:1/1]"
        :class="{ '[transform:rotateY(180deg)]': turned }"
      >
        <div
          class="grid grid-rows-[auto_auto_auto_minmax(0,1fr)] gap-3 overflow-hidden rounded-[18px] bg-(--surface-hi) p-5 shadow-(--elev-1)"
          :class="{ invisible: turned }"
          :aria-hidden="turned"
        >
          <p class="font-display text-xl leading-tight font-bold [font-stretch:112%]">
            {{ TITLE }}
          </p>
          <p class="text-sm leading-snug text-(--ink-dim)">
            {{ LEAD }}
          </p>
          <code class="slot block px-3 py-2 text-xs [--slot-r:var(--r-sm)]">{{ CODE }}</code>
          <!-- The rest of the page, too small to read, down to the sheet's foot. -->
          <span
            class="mt-1 block bg-[repeating-linear-gradient(180deg,var(--ink-dim)_0_5px,transparent_5px_17px)] opacity-20 [mask:linear-gradient(#000,transparent_82%)]"
            aria-hidden="true"
          />
        </div>
        <div
          class="lcd grid content-start gap-3 p-4 font-mono text-xs leading-relaxed text-(--lcd-ink) [transform:rotateY(180deg)]"
          :class="{ invisible: !turned }"
          :aria-hidden="!turned"
        >
          <p class="px text-2xl leading-none">
            # {{ TITLE }}
          </p>
          <p>&gt; {{ LEAD }}</p>
          <p
            class="whitespace-pre-line"
            v-text="SOURCE"
          />
        </div>
      </div>
    </div>
    <p class="flex flex-wrap gap-x-4 gap-y-1.5 px-1 font-mono text-xs">
      <a
        v-for="list in LISTS"
        :key="list"
        :href="list"
        class="text-(--ok) underline-offset-4 hover:underline"
      >{{ list }}</a>
    </p>
  </div>
</template>
