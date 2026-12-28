import type { RouterConfig } from '@nuxt/schema'
import { START_LOCATION } from 'vue-router'

/** Where a page opens: where the reader left it, at the hash, or at its top. */
function place(hash: string, saved: { left: number, top: number } | null) {
  if (saved) return saved
  const target = hash && document.getElementById(decodeURIComponent(hash.slice(1)))
  if (!target) return { left: 0, top: 0 }
  return { el: target, top: Number.parseFloat(getComputedStyle(target).scrollMarginTop) + Number.parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop || '0') || 0 }
}

// Nuxt's own scrolls once the loading bar is done, a moment after the view
// transition (`app.viewTransition`) has taken its picture of the new page: a
// reader who went back saw its top first, then a jump to where they had
// been. This one scrolls as the page is in the document, before the picture.
export default {
  scrollBehavior(to, from, saved) {
    if (from === START_LOCATION && !saved && !to.hash) return false
    if (from === START_LOCATION) return place(to.hash, saved)
    if (to.path.replace(/\/$/, '') === from.path.replace(/\/$/, '')) return to.hash || from.hash ? place(to.hash, saved) : false
    if (to.meta.scrollToTop === false) return false
    const nuxtApp = useNuxtApp()
    const router = useRouter()
    return new Promise(resolve => nuxtApp.hooks.hookOnce('page:finish', () => {
      resolve(router.currentRoute.value.fullPath === to.fullPath ? place(to.hash, saved) : false)
    }))
  },
} satisfies RouterConfig
