export default defineNuxtConfig({
  modules: ['nuxt-backend'],
  devtools: { enabled: true },
  app: { head: { title: 'Convex Auth example', htmlAttrs: { lang: 'en' } } },
  compatibilityDate: '2026-10-14',
  telemetry: false,
})
