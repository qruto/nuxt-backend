// Registered in place of the SDK's own client plugins when the build drops
// the SDK's tracing and the app has no client config of its own
// (src/nuxt/monitoring.ts). The SDK's module then finds no client config
// (its config directory, ./idle, holds the server's alone), so nothing
// imports the SDK up front: this plugin starts it once the page is ready
// and idle, from a chunk of its own, and every page's initial JavaScript is
// spared it. Until then it holds what the app, a component or the page
// threw, and reports it once the SDK runs and the package's plugins have it
// (./handoff.ts); from then on the app's and the components' errors go
// straight to it, and the SDK's own handlers take the page's.
import { defineNuxtPlugin, isNuxtError, onNuxtReady, useRuntimeConfig } from '#imports'
import { handOver } from './handoff'

/** A Nuxt error the SDK leaves unreported, as its own plugin does: a redirect, a missing page, any 4xx. */
function expected(error: unknown): boolean {
  const status = isNuxtError(error) ? error.status : undefined
  return status !== undefined && status >= 300 && status < 500
}

type Failure = { error: unknown, info?: string, fromComponent?: boolean } | { error: unknown, page: true }

export default defineNuxtPlugin({
  name: 'nuxt-backend:monitoring-at-idle',
  enforce: 'pre',
  setup(nuxtApp) {
    const config = useRuntimeConfig()
    // Where the app's files are served from, which the SDK reads for its
    // stack frames and its tunnel: its own client plugin sets these.
    Object.assign(globalThis, {
      __sentry_nuxt_base_path: config.app.baseURL,
      __sentry_nuxt_build_assets_dir: config.app.buildAssetsDir,
      __sentry_nuxt_cdn_url: config.app.cdnURL,
    })
    let report: ((failure: Failure) => void) | undefined
    const held: Failure[] = []
    const failed = (failure: Failure) => report ? report(failure) : void held.push(failure)
    nuxtApp.hook('app:error', (error) => {
      if (!expected(error)) failed({ error })
    })
    nuxtApp.hook('vue:error', (error, _instance, info) => {
      if (!expected(error)) failed({ error, info, fromComponent: true })
    })
    const onError = (event: ErrorEvent) => failed({ error: event.error ?? event.message, page: true })
    const onRejection = (event: PromiseRejectionEvent) => failed({ error: event.reason, page: true })
    window.addEventListener('error', onError)
    window.addEventListener('unhandledrejection', onRejection)
    onNuxtReady(async () => {
      const { startSdk, reportAppError, reportPageError } = await import('./start')
      handOver(startSdk(config.public.backend.monitoring))
      // The SDK's global handlers take the page's errors from here.
      window.removeEventListener('error', onError)
      window.removeEventListener('unhandledrejection', onRejection)
      report = failure => 'page' in failure ? reportPageError(failure.error) : reportAppError(failure.error, failure.info, failure.fromComponent)
      for (const failure of held.splice(0)) report(failure)
    })
  },
})
