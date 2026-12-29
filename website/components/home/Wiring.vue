<script setup lang="ts">
import type { FunctionalComponent, VNode } from 'vue'
import { HOME_FILE_USES, HOME_FILES, HOME_WIRES } from '~~/shared/home'

/**
 * The wiring, as an editor shows it: the folder by who writes each file, the
 * file that is open, and a screen that explains it. It opens on the one the
 * reader writes: pick a line of it, in the code or by its tab, and the
 * screen says what the line brings, down to every function by name
 * (Functions.vue). The code is the block's slot: a fence per file, which
 * `pnpm docs:lookups` writes into content/index.md from
 * templates/starter/backend, coloured as the page is built, so no
 * highlighter loads here. Every fence is in the page and one is shown, so
 * a file opens at once.
 */
const slots = defineSlots<{ default?: () => VNode[] }>()
const files = HOME_FILES.flatMap(group => group.files)
const open = ref(files[0]!)
const own = computed(() => open.value === files[0])
/** The slot's fences, in the order of the files, each hidden but the open one's. */
const Fences: FunctionalComponent = () => (slots.default?.() ?? []).filter(node => typeof node.type !== 'symbol')
  .map((node, index) => h('div', { key: files[index], hidden: files[index] !== open.value, class: 'fence' }, [node]))
const at = ref(0)

// The fence is markup of its own: a line is found by its words.
const code = useTemplateRef<HTMLElement>('code')
const wireOf = (line: Element) => HOME_WIRES.findIndex(wire => wire.line === line.textContent?.trim())
function light() {
  for (const line of code.value?.querySelectorAll<HTMLElement>('.fence:first-child .line') ?? []) {
    const index = wireOf(line)
    line.toggleAttribute('data-wire', index >= 0)
    line.toggleAttribute('data-lit', index === at.value)
  }
}
function pick(event: Event) {
  const line = (event.target as Element).closest('[data-wire]')
  if (line) at.value = wireOf(line)
}
onMounted(light)
watch(at, light, { flush: 'post' })
</script>

<template>
  <section class="groove bay">
    <HomeSectionHead title="One file wires it all.">
      This is all of it. Pick a line to see what it brings, or open the files the package keeps for you.
    </HomeSectionHead>

    <div class="socket md:grid-cols-[14rem_minmax(0,1fr)] xl:h-[41rem] xl:grid-cols-[14rem_minmax(0,1fr)_25rem] xl:grid-rows-[minmax(0,1fr)]">
      <!-- The folder, by who writes each file after init. -->
      <div class="bank md:[--end:var(--joint)] xl:[--bottom:var(--corner)]">
        <div
          class="grid content-start gap-8 p-7"
          role="group"
          aria-label="The backend folder"
        >
          <p class="flex items-center gap-2.5 font-mono text-sm font-semibold">
            <UIcon
              name="i-lucide-folder-open"
              class="size-4"
            />backend
          </p>
          <dl class="grid gap-5 max-md:grid-cols-[repeat(auto-fit,minmax(11rem,1fr))]">
            <div
              v-for="group in HOME_FILES"
              :key="group.owner"
              class="grid content-start gap-1.5"
            >
              <dt class="flex items-center gap-2 text-xs text-(--ink-dim)">
                <Led :tone="group.owner === 'Yours' ? 'ok' : 'off'" />{{ group.owner }}
              </dt>
              <dd
                v-for="file in group.files"
                :key="file"
              >
                <button
                  type="button"
                  class="-mx-2.5 w-[calc(100%+1.25rem)] cursor-pointer rounded-(--r-sm) px-2.5 py-2 text-start font-mono text-xs hover:text-(--ok) active:bg-(--sink)"
                  :class="file === open ? 'slot font-semibold [--slot-r:var(--r-sm)]' : 'hover:bg-(--sink)/60'"
                  :aria-pressed="file === open"
                  @click="open = file"
                >
                  {{ file }}
                </button>
              </dd>
            </div>
          </dl>
          <DocsLink
            to="/docs/reference/configuration/project-files"
            about="the backend folder"
            class="text-sm"
          />
        </div>
      </div>

      <div
        ref="code"
        class="lines grid min-h-0 min-w-0 rounded-(--lcd-r) md:[--start:var(--joint)] md:[--top:var(--corner)] xl:[--bottom:var(--corner)] xl:[--end:var(--joint)] [&_.code-plate]:rounded-t-[inherit] [&_.fence]:rounded-[inherit] [&_.fence>div]:rounded-[inherit] [&_pre]:[--lcd-r:inherit]! [&_pre]:[--lcd-rim:0px]! [&_.fence>div]:my-0 [&_.fence>div]:flex [&_.fence>div]:h-full [&_.fence>div]:flex-col [&_.fence]:min-h-0 [&_.fence]:min-w-0 [&_[data-wire]]:cursor-pointer [&_pre]:min-h-0 [&_pre]:grow [&_pre]:overflow-auto [&_pre]:text-xs [&_pre]:leading-[1.9] max-xl:[&_pre]:max-h-[36rem] xl:[&_pre]:text-[13px]"
        @click="pick"
      >
        <Fences />
      </div>

      <div class="grid min-h-0 grid-cols-[minmax(0,1fr)] md:max-xl:col-span-2 xl:[--start:var(--joint)] xl:[--top:var(--corner)]">
        <div
          class="lcd grid min-h-0 gap-7 p-6"
          :class="own ? 'grid-rows-[auto_minmax(0,1fr)]' : 'content-start'"
          role="group"
          aria-label="What the open file does"
        >
          <template v-if="!own">
            <p class="px text-4xl leading-[0.9] wrap-anywhere">
              {{ open }}
            </p>
            <p class="text-base leading-snug text-(--lcd-ink) text-pretty">
              {{ HOME_FILE_USES[open]!.what }}
            </p>
            <p class="border-t border-(--ok-lit)/18 pt-4 text-sm leading-snug text-(--lcd-ink) text-pretty">
              {{ HOME_FILE_USES[open]!.how }}
            </p>
          </template>
          <div
            v-show="own"
            class="slot grid grid-cols-3 gap-1 p-1"
          >
            <button
              v-for="(entry, index) in HOME_WIRES"
              :key="entry.tab"
              type="button"
              class="px cursor-pointer rounded-(--r-sm) py-2 text-lg leading-none focus-visible:outline-2 focus-visible:outline-(--ok-lit)"
              :class="index === at ? '[background:var(--key-face)] shadow-(--key-shadow)' : 'opacity-75 hover:opacity-100'"
              :aria-pressed="index === at"
              @click="at = index"
            >
              {{ entry.tab }}
            </button>
          </div>
          <div
            v-for="(entry, index) in HOME_WIRES"
            v-show="own && index === at"
            :key="entry.unit"
            class="grid min-h-0 content-start gap-4"
            :class="{ 'grid-rows-[auto_auto_minmax(0,1fr)] content-stretch': !index }"
          >
            <p class="flex flex-wrap items-baseline gap-x-3">
              <span class="px px-big text-[5.5rem] leading-[0.8]">{{ entry.count }}</span>
              <span class="px text-3xl leading-none">{{ entry.unit }}</span>
            </p>
            <p class="text-sm leading-snug text-(--lcd-ink) text-pretty">
              {{ entry.what }}
            </p>
            <LazyHomeFunctions
              v-if="!index"
              :hydrate-on-visible="{ rootMargin: '300px' }"
              class="max-xl:h-[30rem]"
            />
            <ul
              v-else
              class="grid"
            >
              <li
                v-for="part in entry.parts"
                :key="part.name"
                class="grid grid-cols-[5rem_minmax(0,1fr)] items-baseline gap-3 border-t border-(--ok-lit)/18 py-3 text-sm text-(--lcd-ink)"
              >
                <span class="px text-xl leading-none">{{ part.name }}</span>{{ 'what' in part ? part.what : '' }}
              </li>
            </ul>
          </div>
        </div>
      </div>
    </div>
  </section>
</template>
