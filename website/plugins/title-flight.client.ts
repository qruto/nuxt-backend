/**
 * Between the homepage and a docs page, the title of the service that leads
 * there flies into the page's own, and back into its module on the way
 * home. This names the one that flies; Capabilities.vue and
 * assets/css/flights.css draw it. Pages change by a view transition
 * (`app.viewTransition`), so a browser without one just changes the page.
 */
export default defineNuxtPlugin(() => {
  const flying = useState<string | undefined>('title-flight')
  useRouter().beforeEach(async (to, from) => {
    flying.value = to.path === '/' ? from.path : from.path === '/' ? to.path : undefined
    document.documentElement.toggleAttribute('data-title-flight', flying.value !== undefined)
    await nextTick()
  })
})
