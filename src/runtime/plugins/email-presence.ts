import { defineNuxtPlugin } from '#imports'

/**
 * Tells the backend, once a day per tab, that the signed-in person used the
 * app, with their browser's time zone: the sunset rule counts app activity
 * as engagement, and quiet hours fall in the person's own time zone
 * (`defineBackend({ email: { caps } })`). Calls `recordTimeZone` of `backend/backend.ts`,
 * and nothing while the app's api is not generated; a failure is left for the
 * next day. Also keeps this device's web push with the person who turned it
 * on: on again when they sign in, dropped when somebody else does.
 * Loads its code only after the app mounted.
 */
export default defineNuxtPlugin({
  name: 'nuxt-backend:email-presence',
  setup(nuxtApp) {
    nuxtApp.hook('app:mounted', () => {
      import('../email/utils/email-presence')
        .then(({ watchPresence }) => nuxtApp.vueApp.runWithContext(watchPresence))
        .catch((cause: unknown) => {
          if (import.meta.dev) console.warn('[nuxt-backend] the email presence watch could not start:', cause)
        })
      // Watched only where this device holds a subscription, which loads the session's client.
      import('../email/utils/push-device')
        .then(({ watchDevicePush }) => watchDevicePush(run => nuxtApp.vueApp.runWithContext(run)))
        .catch((cause: unknown) => {
          if (import.meta.dev) console.warn('[nuxt-backend] the push device watch could not start:', cause)
        })
    })
  },
})
