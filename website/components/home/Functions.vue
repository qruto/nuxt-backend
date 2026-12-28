<script setup lang="ts">
import { FUNCTION_GROUPS } from '~~/shared/home'
import LISTS from '~~/shared/home-lists.json'

/**
 * Every function the star export deploys, for the wiring screen: its name
 * and what it does, under the heading of its group, which stays in sight as
 * the list scrolls. A key per group jumps to it, and the one being read is
 * lit. Most take a signed-in person, which the line over the list says once,
 * so only the others name who may call them. A word in the field keeps the
 * ones whose name or line has it. The list is long, so it loads as the
 * reader comes near it.
 */
const WHO: Record<string, { label: string, icon: string }> = {
  public: { label: 'No sign-in needed', icon: 'i-lucide-globe' },
  member: { label: 'Workspace members', icon: 'i-lucide-users' },
  admin: { label: 'Admins only', icon: 'i-lucide-shield' },
}
const looked = ref('')
const groups = computed(() => {
  const word = looked.value.trim().toLowerCase()
  return FUNCTION_GROUPS.map(({ name, short, domains }) => ({
    name,
    short,
    functions: LISTS.functions.filter(entry => (domains as readonly string[]).includes(entry.domain) && `${entry.name} ${entry.what}`.toLowerCase().includes(word)),
  })).filter(group => group.functions.length > 0)
})
const found = computed(() => groups.value.reduce((sum, group) => sum + group.functions.length, 0))

const list = useTemplateRef<HTMLElement>('list')
const sections = useTemplateRef<HTMLElement[]>('sections')
const reading = ref(0)
/** The group at the top of the list; the last one once the list is at its end. */
function follow() {
  const box = list.value!
  const tops = (sections.value ?? []).map(section => section.offsetTop)
  const atEnd = box.scrollTop + box.clientHeight >= box.scrollHeight - 2
  reading.value = atEnd && box.scrollTop > 0 ? tops.length - 1 : Math.max(0, tops.findLastIndex(top => top <= box.scrollTop + 8))
}
/** The list is long, so a jump lands just short of its group and glides the rest of the way. */
function jump(index: number) {
  const box = list.value!
  const top = sections.value![index]!.offsetTop
  if (!prefersStill()) box.scrollTop = Math.min(Math.max(box.scrollTop, top - 240), top + 240)
  box.scrollTo({ top, behavior: prefersStill() ? 'auto' : 'smooth' })
}
watch(looked, () => {
  list.value!.scrollTop = 0
  reading.value = 0
}, { flush: 'post' })
</script>

<template>
  <div class="grid min-h-0 grid-rows-[auto_auto_minmax(0,1fr)] gap-4">
    <label class="slot flex items-center gap-2.5 px-3.5 py-2.5 focus-within:outline-2 focus-within:outline-(--ok-lit)">
      <UIcon
        name="i-lucide-search"
        class="size-4 shrink-0"
      />
      <input
        v-model="looked"
        type="search"
        autocomplete="off"
        class="min-w-0 flex-1 bg-transparent text-base text-(--lcd-ink) caret-(--ok-lit) outline-none placeholder:text-(--lcd-ink) placeholder:opacity-75 sm:text-sm"
        placeholder="Look for a function"
        aria-label="Look for a function"
      >
      <span
        class="px text-lg leading-none"
        role="status"
      >{{ found }}<span class="sr-only"> functions</span></span>
    </label>
    <div
      class="flex flex-wrap gap-1.5"
      role="group"
      aria-label="Jump to a group"
    >
      <button
        v-for="(group, index) in groups"
        :key="group.name"
        type="button"
        class="k k-xs gap-1.5! normal-case! tracking-normal!"
        :aria-current="index === reading ? 'true' : undefined"
        :aria-label="`${group.name}, ${group.functions.length}`"
        @click="jump(index)"
      >
        {{ group.short }}<span class="font-normal">{{ group.functions.length }}</span>
      </button>
    </div>
    <div
      ref="list"
      class="relative -me-2 overflow-y-auto pe-2 [scrollbar-color:var(--ok-lit)_transparent] [scrollbar-width:thin] focus-visible:outline-2 focus-visible:outline-(--ok-lit)"
      role="region"
      aria-label="Functions by group"
      tabindex="0"
      @scroll.passive="follow"
    >
      <section
        v-for="group in groups"
        :key="group.name"
        ref="sections"
        class="pb-4"
      >
        <h3 class="px sticky top-0 z-1 rounded-lg bg-(--lcd-ground) px-2 pt-1 pb-1.5 text-2xl leading-tight">
          {{ group.name }}
        </h3>
        <ul class="gap-x-8 md:max-xl:columns-2">
          <li
            v-for="entry in group.functions"
            :key="entry.name"
            class="grid break-inside-avoid gap-y-1 border-b border-(--ok-lit)/14 px-2 py-2.5 transition-colors duration-150 hover:bg-(--ok-lit)/10"
          >
            <span class="font-mono text-[13px] font-semibold wrap-anywhere text-(--ok-lit)">{{ entry.name }}</span>
            <span class="text-sm leading-snug text-(--lcd-ink) text-pretty">{{ entry.what }}</span>
            <span
              v-if="WHO[entry.access]"
              class="flex items-center gap-1.5 text-xs text-(--lcd-ink) opacity-80"
            ><UIcon
              :name="WHO[entry.access]!.icon"
              class="size-3.5 shrink-0"
            />{{ WHO[entry.access]!.label }}</span>
          </li>
        </ul>
      </section>
      <p
        v-if="!found"
        class="px py-6 text-2xl leading-none"
      >
        Nothing by that name
      </p>
    </div>
  </div>
</template>
