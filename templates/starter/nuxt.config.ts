export default defineNuxtConfig({
  modules: ['nuxt-backend'],
  devtools: { enabled: true },
  // The tab's title, and the language screen readers pronounce the page in.
  // The packaged pages declare their own; this covers the app's pages.
  app: { head: { title: 'Your app', htmlAttrs: { lang: 'en' } } },
  css: ['~/assets/main.css'],
  compatibilityDate: '2026-10-14',
})
