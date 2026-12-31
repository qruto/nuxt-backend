import { defineNuxtModule } from '@nuxt/kit'

// NO BACKEND CLIENT. The site has no Convex deployment and nobody signs in on
// it, but nuxt-backend's base module still adds a client plugin that builds
// the Convex client and Better Auth's session store on every page, some 90 kB
// of a docs page's JavaScript. This takes that plugin out, with the one that
// reloads the page when a deploy removed the auth client's chunk, and the
// server's half, which asks the deployment for a session on each render and
// logs an error when there is none to ask.
// scripts/check-website-bundle.mjs fails CI when a page's scripts hold either.

/** nuxt-convex-module's client plugin, wherever the package is installed. */
const CLIENT_PLUGIN = /nuxt-convex-module\/dist\/runtime\/better-auth\/vue\/plugin\.client(?:\.m?js)?$/

/** Its plugin that reloads the page once a deploy removed the auth client's chunk. */
const CHUNK_RELOAD_PLUGIN = /nuxt-convex-module\/dist\/runtime\/better-auth\/nuxt\/chunk-reload\.client(?:\.m?js)?$/

/** Its plugin that reads the visitor's session while a page renders. */
const SERVER_PLUGIN = /nuxt-convex-module\/dist\/runtime\/better-auth\/vue\/plugin\.server(?:\.m?js)?$/

/** An app's plugins without the backend client's; throws when the client or the server plugin is not among them, so a renamed file can't bring it back unseen. */
export function withoutBackendClient<Plugin extends { src: string }>(plugins: Plugin[]): Plugin[] {
  const isPlugin = (plugin: Plugin, pattern: RegExp) => pattern.test(plugin.src.replaceAll('\\', '/'))
  for (const [half, pattern] of [['client', CLIENT_PLUGIN], ['server', SERVER_PLUGIN]] as const) {
    if (plugins.some(plugin => isPlugin(plugin, pattern))) continue
    throw new Error(`[no-backend-client] nuxt-convex-module's ${half} plugin is not in the app: update ${half.toUpperCase()}_PLUGIN in website/modules/no-backend-client.ts.`)
  }
  return plugins.filter(plugin => ![CLIENT_PLUGIN, SERVER_PLUGIN, CHUNK_RELOAD_PLUGIN].some(pattern => isPlugin(plugin, pattern)))
}

export default defineNuxtModule({
  meta: { name: 'no-backend-client' },
  setup(_options, nuxt) {
    nuxt.hook('app:resolve', (app) => {
      app.plugins = withoutBackendClient(app.plugins)
    })
  },
})
