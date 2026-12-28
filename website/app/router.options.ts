import type { RouterConfig } from '@nuxt/schema'
import { START_LOCATION } from 'vue-router'
import { scrollPlace } from '../utils/scroll-place'

// Nuxt's own scrolls once the loading bar is done, a moment after the view
// transition (`experimental.viewTransition`) has taken its picture of the new page: a
// reader who went back saw its top first, then a jump to where they had
// been. This one scrolls as the page is in the document, before the picture.
export default {
  scrollBehavior(to, from, saved) {
    if (from === START_LOCATION && !saved && !to.hash) return false
    if (from === START_LOCATION) return scrollPlace(to.hash, saved)
    if (to.path.replace(/\/$/, '') === from.path.replace(/\/$/, '')) return to.hash || from.hash ? scrollPlace(to.hash, saved) : false
    if (to.meta.scrollToTop === false) return false
    const nuxtApp = useNuxtApp()
    const router = useRouter()
    return new Promise(resolve => nuxtApp.hooks.hookOnce('page:finish', () => {
      resolve(router.currentRoute.value.fullPath === to.fullPath ? scrollPlace(to.hash, saved) : false)
    }))
  },
} satisfies RouterConfig
