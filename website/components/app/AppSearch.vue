<script setup lang="ts">
// Docus's AppSearch (app/components/app/AppSearch.vue), with the full-text
// search (`search.fts` in app.config.ts) ranked for this site: a section
// written by hand outranks one the reference generates from the code
// (shared/search-ranking.ts). It asks for ten times the results it shows,
// ranks them again by weight, and keeps the best. The weights load with the
// first search: their table of generated sections (shared/docs-routes.ts)
// would otherwise sit in every page's initial JavaScript. It offers no
// theme: the scheme is the operating system's. It opens as a screen, and the
// one in the header flies into it (assets/css/flights.css). Nuxt UI's own
// transition is off: a closing dialog waits for its animation to end, and
// none runs while the browser holds the page for the flight. The dialog takes a
// moment to open, longer the first time, when its code loads: what the reader
// types in it goes into the field all the same.
import type { ContentNavigationItem, PageCollections } from '@nuxt/content'
import { promiseTimeout, useEventListener, useTimeoutFn } from '@vueuse/core'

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

// The flight between the two: every way to open or close the search sets
// `open`, so it is caught there, put back until the browser has its picture
// of the page as it is, and set again inside the view transition.
let flying = false
watch(open, (value) => {
  if (!flying && value) catchTyping()
  else if (!flying) stopCatching()
  if (flying || !document.startViewTransition || prefersStill()) return
  const { dataset } = document.documentElement
  flying = true
  open.value = !value
  dataset.searchFlight = ''
  const flight = document.startViewTransition(async () => {
    open.value = value
    // The dialog's own code loads the first time it opens.
    for (let wait = 0; wait < 40 && !!document.querySelector('.search-screen') !== value; wait++) await promiseTimeout(10)
  })
  // A page change takes the flight over: the search is open or shut all the same.
  flight.ready.catch(() => {})
  flight.finished.finally(() => {
    flying = false
    delete dataset.searchFlight
  })
}, { flush: 'sync' })

if (useFts) {
  // Once the screen has come on: opening the index is work for the main
  // thread, and the first frames are the animation's.
  const { start } = useTimeoutFn(() => {
    if (searchStatus.value === 'idle') init()
  }, 600, { immediate: false })
  watch(open, value => value && start())
}

const links = computed(() => useFts
  ? props.navigation?.filter(item => item.children?.length).map(item => ({
      label: item.title,
      icon: item.icon,
      to: item.children![0]!.path,
    }))
  : undefined,
)
</script>

<template>
  <LazyUContentSearch
    v-model:search-term="term"
    :files="files"
    :search="search"
    :search-status="searchStatus"
    :links="links"
    :navigation="navigation"
    :color-mode="false"
    :transition="false"
    placeholder="Search the docs"
    :ui="{
      modal: 'search-screen lcd lcd-page menu [--lcd-cast:0_24px_60px_light-dark(rgb(16_37_26/0.14),rgb(0_0_0/0.45))] fixed! top-3 -translate-y-0! origin-top will-change-transform sm:top-[9dvh] divide-(--ok-lit)/18',
      input: 'h-16 [&>input]:h-16 [&>input]:font-(family-name:--font-lcd) [&>input]:text-2xl [&>input]:font-bold [&>input]:tracking-[0.04em] [&>input]:text-(--ok-lit) [&>input]:caret-(--ok-lit) [&>input]:placeholder:text-(--ok-lit)/75',
      label: 'stamp text-(--lcd-ink)!',
      itemLabel: 'text-base',
    }"
  />
</template>
