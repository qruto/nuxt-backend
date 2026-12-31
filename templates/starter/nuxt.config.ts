export default defineNuxtConfig({
  // The sitemap reads the blog, so its module comes before @nuxt/content.
  modules: ['nuxt-backend', '@nuxtjs/robots', '@nuxtjs/sitemap', '@nuxt/content'],
  devtools: { enabled: true },
  // The tab's title, and the language screen readers pronounce the page in.
  // The packaged pages declare their own; this covers the app's pages.
  app: { head: { title: 'Your app', htmlAttrs: { lang: 'en' } } },
  css: ['~/assets/main.css'],
  content: {
    // Node's own SQLite, so there is no package to compile.
    experimental: { sqliteConnector: 'native' },
    // Code in a post keeps the page's colours, by day and by night. For
    // coloured code, name a theme for each: https://content.nuxt.com/docs/getting-started/configuration#highlight
    build: { markdown: { highlight: false } },
  },
  // The public pages share one frame, app/layouts/site.vue. The blog is
  // written to files by `nuxt build`: its index names the posts to write.
  // The sitemap lists a path that is written out here, so `/pricing`, which
  // exists only while you sell something, ends in `/**`: its page lists it.
  routeRules: {
    '/': { appLayout: 'site' },
    '/pricing/**': { appLayout: 'site' },
    '/legal/**': { appLayout: 'site' },
    '/blog': { prerender: true },
    '/blog/**': { appLayout: 'site' },
  },
  compatibilityDate: '2026-10-14',
})
