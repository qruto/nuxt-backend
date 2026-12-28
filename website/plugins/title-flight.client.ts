/**
 * Between the homepage and a docs page, the title of the service that leads
 * there flies into the page's own, and back into its module on the way
 * home. This names the one that flies; Capabilities.vue and
 * assets/css/flights.css draw it. Pages change by a view transition
 * (`experimental.viewTransition`), so a browser without one just changes the page.
 */
export default defineNuxtPlugin((nuxtApp) => {
  const flying = useState<string | undefined>('title-flight')
  function name(path?: string) {
    flying.value = path
    document.documentElement.toggleAttribute('data-title-flight', path !== undefined)
  }
  let flights = 0
  useRouter().beforeEach(async (to, from) => {
    flights++
    name(to.path === '/' ? from.path : from.path === '/' ? to.path : undefined)
    await nextTick()
  })
  // Landed: the name comes off, unless the reader has left again since.
  nuxtApp.hook('page:view-transition:start', ({ finished }) => {
    const flight = flights
    finished.catch(() => {}).finally(() => flight === flights && name())
  })
})
