import { addPlugin, addServerHandler, createResolver, defineNuxtModule } from '@nuxt/kit'
import { CODE_ROUTE, NOTES_ROUTE } from './runtime/route'

// THE TRY KIT'S REVIEW NOTES AND ONE-CLICK SIGN-IN, IN DEVELOPMENT ONLY. While the maintainer
// clicks through the playground and the docs (`pnpm try`), pressing N on a
// page leaves a note about it, and the element under the pointer, in
// `.review/notes.jsonl` at the repository root (gitignored); `pnpm
// try:notes` exports them as Markdown by page. "Sign in as" signs in as the
// owner, the member or the admin the kit seeded: only where `pnpm try`
// serves the app to this machine alone, and says where the deployment's log
// is (TRY_KIT_DEPLOYMENT_URL, TRY_KIT_ADMIN_KEY), which holds the code.
//
// A production build never sees any of it: the module lives in the
// website's dev-only layer (website/dev, which nuxt.config.ts extends in
// `nuxt dev` alone), it stops here outside `nuxt dev` all the same, and
// the endpoints refuse on their own outside a dev server too. It lives in the
// website, never in the package an app installs.

export default defineNuxtModule({
  meta: { name: 'try-kit' },
  setup(_options, nuxt) {
    if (!nuxt.options.dev) return
    const { resolve } = createResolver(import.meta.url)
    // `origin`: where `pnpm try` serves the app (NUXT_TRY_KIT_ORIGIN), from which notes come too.
    const tryKit: { notesFile: string, origin: string } = { notesFile: resolve('../../../../.review/notes.jsonl'), origin: '' }
    Object.assign(nuxt.options.runtimeConfig, { tryKit })
    addServerHandler({ route: NOTES_ROUTE, method: 'post', handler: resolve('./runtime/notes-handler') })
    addPlugin({ src: resolve('./runtime/review-notes.client'), mode: 'client' })
    if (!process.env.TRY_KIT_DEPLOYMENT_URL || !process.env.TRY_KIT_ADMIN_KEY) return
    addServerHandler({ route: CODE_ROUTE, method: 'post', handler: resolve('./runtime/code-handler') })
    addPlugin({ src: resolve('./runtime/sign-in-as.client'), mode: 'client' })
  },
})
