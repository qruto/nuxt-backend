<script setup lang="ts">
// Docus's AppSearch (app/components/app/AppSearch.vue), with the full-text
// search (`search.fts` in app.config.ts) ranked for this site: a section
// written by hand outranks one the reference generates from the code
// (shared/search-ranking.ts). It asks for ten times the results it shows,
// ranks them again by weight, and keeps the best. The weights load with the
// first search: their table of generated sections (shared/docs-routes.ts)
// would otherwise sit in every page's initial JavaScript. It offers no
// theme: the scheme is the operating system's. The header's field itself comes
// down and opens into it (assets/css/flights.css), in place of Nuxt UI's own
// transition: it moves by itself, so the page behind it is not drawn again,
// which Safari takes a second for. "/" opens it as well. The dialog takes a moment to
// open, longer the first time, when its code loads: what the reader types in it
// goes into the field all the same.
import type { ContentNavigationItem, PageCollections } from '@nuxt/content'
import { useEventListener, useMediaQuery, useTimeoutFn } from '@vueuse/core'

const props = defineProps<{
  navigation?: ContentNavigationItem[]
}>()

const appConfig = useAppConfig()
const { locale, isEnabled } = useDocusI18n()

/** Docus's collection key for a locale (its utils/locale.ts): lower-cased, `-` as `_`. */
const getLocaleKey = (code: string) => code.toLowerCase().replace(/-/g, '_')

const collectionName = computed(() => (isEnabled.value ? `docs_${getLocaleKey(locale.value)}` : 'docs') as keyof PageCollections)
const useFts = appConfig.search.fts

const { data: files } = useFts
  ? { data: ref(null) }
  : useLazyAsyncData(`search_${collectionName.value}`, () => queryCollectionSearchSections(collectionName.value), {
      server: false,
      watch: [locale],
    })

const { search: searchSections, status: searchStatus, init } = useFts
  ? useSearchCollection(collectionName, { immediate: false, ignoredTags: ['style'] })
  : { search: undefined, status: ref(undefined), init: () => {} }

type Search = NonNullable<typeof searchSections>

/** The full-text search, its results re-ranked by where each section comes from. */
const search: Search | undefined = searchSections && (async (query, options) => {
  const limit = options?.limit ?? 20
  const [{ rankByWeight }, sections] = await Promise.all([
    import('#shared/search-ranking'),
    searchSections(query, { ...options, limit: limit * 10 }),
  ])
  return rankByWeight(sections, limit)
})

const { open } = useContentSearch()

// What the reader types between asking for the search and its field taking the
// focus: each key goes into the term, which the field then shows.
const term = ref('')
let stopCatching = () => {}
function catchTyping() {
  stopCatching()
  const keys = useEventListener(window, 'keydown', (event) => {
    if (event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return
    if (event.key === 'Backspace') term.value = term.value.slice(0, -1)
    else if (event.key.length === 1) term.value += event.key
    else return
    event.preventDefault()
  }, { capture: true })
  const focus = useEventListener(window, 'focusin', ({ target }) => {
    if ((target as Element).matches('.search-screen input')) stopCatching()
  })
  stopCatching = () => {
    keys()
    focus()
  }
}
// An early press has opened the search before this is here, so each of these
// watchers also answers a dialog that is open already.
watch(open, value => value ? catchTyping() : stopCatching(), { flush: 'sync', immediate: open.value })

if (useFts) {
  // Once the screen has come on: opening the index is work for the main
  // thread, and the first frames are the animation's.
  const { start } = useTimeoutFn(() => {
    if (searchStatus.value === 'idle') init()
  }, 600, { immediate: false })
  watch(open, value => value && start())
}

defineShortcuts({ '/': () => {
  open.value = true
} })

// Where the header's field is, for the dialog to come out of and go back into.
const measure = () => {
  const field = [...document.querySelectorAll<HTMLElement>('.search-field')].find(({ offsetParent }) => offsetParent)
  if (!field) return
  const { left, top, width, height } = field.getBoundingClientRect()
  const { style, clientWidth } = document.documentElement
  style.setProperty('--field-x', `${left - clientWidth / 2}px`)
  style.setProperty('--field-y', `${top}px`)
  style.setProperty('--field-w', `${width}px`)
  style.setProperty('--field-s', `${height / 56}`)
}
watch(open, measure, { flush: 'sync', immediate: open.value })

// The dialog's prompt types as the field's does, two topics and no more: what
// moves beside a list being read has to stop by itself within five seconds.
const { typed, type } = useSearchPrompt()
watch(() => open.value && !term.value, empty => type(empty ? 2 : 0), { immediate: open.value })

/** The docs' own tabs, each with what is in it, and what readers come for. */
const groups = computed(() => [
  {
    id: 'sections',
    label: 'Sections',
    items: props.navigation?.filter(item => item.children?.length).map(({ title, icon, children }) => ({
      label: title,
      icon: icon as string,
      to: children![0]!.path,
      description: children!.slice(1, 4).map(child => child.title).join(', '),
    })) ?? [],
  },
  { id: 'topics', label: 'Often looked for', items: term.value ? [] : SEARCH_TOPICS.slice(0, 6) },
])

const keyboard = useMediaQuery('(hover: hover) and (width >= 40rem)')
</script>

<template>
  <LazyUContentSearch
    v-model:search-term="term"
    :files="files"
    :search="search"
    :search-status="searchStatus"
    :navigation="navigation"
    :groups="useFts ? groups : undefined"
    :color-mode="false"
    :transition="false"
    :placeholder="typed || ' '"
    :input="{ 'aria-label': SEARCH_NAME }"
    :close="{ class: 'k k-xs k-cap', size: 'xs' }"
    class="search-screen lcd menu fixed! top-(--top) -translate-y-0! will-change-transform h-auto! max-h-[min(26rem,82dvh)] sm:max-h-[min(42rem,82dvh)]"
    :ui="{
      input: 'search-line h-14 [&>input]:h-14 [&>input]:ps-12 [&>input]:pe-14 [&>input]:font-display [&>input]:text-2xl [&>input]:text-(--lcd-ok) [&>input]:caret-(--ok-lit) [&>input]:placeholder:text-(--lcd-ok)/80',
      group: 'p-2',
      label: 'stamp px-2 pt-2.5 pb-2 text-(--lcd-ink)!',
      item: 'items-center gap-3 px-2 py-1.5 before:rounded-(--r-sm)',
      itemLabel: 'font-display text-base/5',
      itemDescription: 'text-xs/4',
    }"
  >
    <template
      v-if="keyboard"
      #footer
    >
      <p class="flex items-center gap-5 px-2.5 py-1.5 text-xs text-(--lcd-ink)">
        <span
          v-for="[keys, does] in [[['arrowup', 'arrowdown'], 'Move'], [['enter'], 'Open'], [['escape'], 'Close']] as const"
          :key="does"
          class="flex items-center gap-1.5 last:ms-auto"
        >
          <UKbd
            v-for="key in keys"
            :key="key"
            :value="key"
            class="k k-cap pointer-events-none [--k-fs:11px] [--k-h:20px]"
          />
          {{ does }}
        </span>
      </p>
    </template>
  </LazyUContentSearch>
</template>
