import { defineNuxtPlugin, useRuntimeConfig } from '#imports'
import { authRoute } from '../core/utils/auth-route'
import { configureProtection, protectedRequests, startBotCheck } from '../protection/state'

/**
 * Bot protection in the browser. On Vercel (a build there sets
 * `backend.botDetection`), BotID's client checks every protected auth request and
 * the proof route, before any of them leaves. It loads beside the app's start
 * rather than ahead of it: a protected request waits for it instead
 * (`startBotCheck`), so none goes out unchecked. It records the challenge's
 * site key too, for the auth client and `useHumanCheck`; the challenge loads
 * on first use.
 */
export default defineNuxtPlugin({
  name: 'nuxt-backend:protection',
  enforce: 'pre',
  setup(nuxtApp) {
    const runtimeConfig = useRuntimeConfig()
    const config = runtimeConfig.public.backend as { botDetection?: boolean, challengeSiteKey?: string } | undefined
    const route = authRoute(runtimeConfig)
    const botDetection = config?.botDetection === true
    configureProtection({
      authRoute: route,
      botDetection,
      challengeSiteKey: config?.challengeSiteKey ?? '',
      // The labels load with the challenge, never with the page.
      caption: () => import('../protection/utils/challenge-caption').then(({ challengeCaption }) => nuxtApp.runWithContext(challengeCaption)),
    })
    if (botDetection) startBotCheck(import('botid/client/core').then(({ initBotId }) => initBotId({ protect: protectedRequests(route) })))
  },
})
