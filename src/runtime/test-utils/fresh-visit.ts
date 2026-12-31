import type { RouteLocationNormalizedLoaded, Router } from 'vue-router'

/** Nowhere yet, as a router is before its first navigation (vue-router's `START_LOCATION`). */
const nowhere = (): RouteLocationNormalizedLoaded => ({ path: '/', name: undefined, params: {}, query: {}, hash: '', fullPath: '/', matched: [], meta: {}, redirectedFrom: undefined })

/** The routers told to start over, until their next visit does. */
const pending = new WeakSet<Router>()
const watched = new WeakSet<Router>()

/**
 * Make the next mount's `route` a visit of its own. The test environment
 * keeps one router for a whole file, on the page the last test ended on, and
 * a router asked for the page it is on goes nowhere: no page guard runs, so a
 * signed-out visit would find the page open. The router leaves the page as
 * the next visit starts (`mountSuspended` calls `replace`), by when the last
 * test's page is unmounted.
 */
export function startNextVisitAfresh(router: Router): void {
  // Nuxt's own router, in an app without pages, runs its middleware every time.
  if (router.getRoutes().length === 0) return
  pending.add(router)
  if (watched.has(router)) return
  watched.add(router)
  const { replace } = router
  router.replace = (to) => {
    if (pending.delete(router)) router.currentRoute.value = nowhere() as typeof router.currentRoute.value
    return replace(to)
  }
}
