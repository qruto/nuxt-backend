import { addPlugin, addServerHandler, createResolver, defineNuxtModule } from '@nuxt/kit'
import { VERSIONS_ROUTE } from './runtime/registry'

// THE VERSIONS DOCK, IN DEVELOPMENT ONLY, AND ONLY UNTIL A CHOICE IS MADE.
// Where the design has more than one answer (runtime/registry.ts), a dock on
// every page switches between them. A choice is an attribute on <html>
// (`data-v-logo="rack"`), so versions.css alone draws each version, and the
// first one is always the site as it ships. Save writes the picks to
// `.review/design-picks.json`; the picked CSS then moves into the site's
// stylesheets and this folder goes.
//
// No build sees it: the module lives in the website's dev-only layer, and
// stops here outside `nuxt dev` all the same.
export default defineNuxtModule({
  meta: { name: 'versions' },
  setup(_options, nuxt) {
    if (!nuxt.options.dev) return
    const { resolve } = createResolver(import.meta.url)
    Object.assign(nuxt.options.runtimeConfig, { versions: { file: resolve('../../../../.review/design-picks.json') } })
    addServerHandler({ route: VERSIONS_ROUTE, method: 'post', handler: resolve('./runtime/picks-handler') })
    addPlugin(resolve('./runtime/versions'))
    nuxt.options.css.push(resolve('./runtime/versions.css'))
    // The mark is drawings, not a style: its stand-in holds all three.
    nuxt.hook('components:extend', (components) => {
      for (const component of components) {
        if (component.pascalName === 'Mark') Object.assign(component, { filePath: resolve('./runtime/Marks.vue'), shortPath: resolve('./runtime/Marks.vue') })
      }
    })
  },
})
