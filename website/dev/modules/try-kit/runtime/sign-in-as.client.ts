import { createApp } from 'vue'
import { defineNuxtPlugin, resolveAuthRedirect, useRouter } from '#imports'
import { PERSONAS } from '../../../../../scripts/try/personas.mjs'
import { CODE_ROUTE, ONE_CLICK } from './route'
import SignInAs from './SignInAs.vue'
import './review-notes.css'

// The one-click sign-in, in a Vue app of its own beside the site's, as the
// review notes are.
export default defineNuxtPlugin((nuxtApp) => {
  const router = useRouter()
  nuxtApp.hook('app:mounted', () => {
    const host = document.createElement('div')
    document.body.append(host)
    createApp(SignInAs, {
      personas: ONE_CLICK.map(key => PERSONAS.find(persona => persona.key === key)!),
      endpoint: CODE_ROUTE,
      onLogin: () => router.currentRoute.value.path === '/login',
      // Where the sign-in page would go; any other page is opened again as the persona.
      destination: () => {
        const { path, query, fullPath } = router.currentRoute.value
        return resolveAuthRedirect(path === '/login' ? query.redirect : fullPath, '/playground/strips')
      },
    }).mount(host)
  })
})
