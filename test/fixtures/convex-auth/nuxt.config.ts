export default defineNuxtConfig({
  modules: ['nuxt-backend'],
  devtools: { enabled: true },
  app: { head: { title: 'Convex Auth example', htmlAttrs: { lang: 'en' } } },
  compatibilityDate: '2026-10-14',
  telemetry: false,
  backend: {
    // A 0.6 app on Convex Auth mode, which 0.7.0 removed: the CLI leaves its
    // functions directory, Convex Auth's own, as it is.
    auth: 'convex-auth',
  },
})
