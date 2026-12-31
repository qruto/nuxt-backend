import { type App, createSSRApp, ssrContextKey, type Component } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { useNuxtApp } from '#app'
import { config } from '@vue/test-utils'
import { vi } from 'vitest'
import { activeBackendMock } from '../../src/runtime/test-utils/mock'

/** `component` as an app over the test's Nuxt app and the backend mock. */
function ssrApp(component: Component): App {
  const app = createSSRApp(component)
  const nuxtApp = useNuxtApp()
  Object.assign(app, { $nuxt: nuxtApp })
  Object.assign(app._context.components, nuxtApp.vueApp._context.components, config.global.components)
  const provides = { ...nuxtApp.vueApp._context.provides, ...activeBackendMock().provides() } as Record<symbol, unknown>
  for (const key of Object.getOwnPropertySymbols(provides)) app.provide(key, provides[key])
  return app
}

/**
 * `component` rendered the way a server renders it, over the backend mock
 * and the test's Nuxt app: setup runs once, a watcher that is not
 * immediate never fires, an async setup is awaited, and the HTML comes
 * back. Compare it with a mount of the same component to prove a server
 * render and its hydration agree.
 */
export async function serverRender(component: Component): Promise<string> {
  const app = ssrApp(component)
  const nuxtApp = useNuxtApp()
  // What runs in the Nuxt app's own context (its shared queries) reads the render's context there.
  const context = {}
  const provides = nuxtApp.vueApp._context.provides as Record<symbol, unknown>
  provides[ssrContextKey] = context
  try {
    return await renderToString(app, context)
  }
  finally {
    Reflect.deleteProperty(provides, ssrContextKey)
  }
}

/**
 * `component` taking over `html`, a server's render of it, in a page that
 * has long hydrated: what a component whose code came late does. The
 * mismatches Vue warns of come back with the element.
 */
export function hydrateLate(component: Component, html: string): { element: HTMLElement, mismatches: string[], unmount: () => void } {
  const element = document.createElement('div')
  element.innerHTML = html
  document.body.append(element)
  const app = ssrApp(component)
  const mismatches: string[] = []
  const hear = (...said: unknown[]) => {
    if (/hydrat/i.test(String(said[0]))) mismatches.push(said.map(String).join(' '))
  }
  const warned = vi.spyOn(console, 'warn').mockImplementation(hear)
  const failed = vi.spyOn(console, 'error').mockImplementation(hear)
  try {
    app.mount(element, true)
  }
  finally {
    warned.mockRestore()
    failed.mockRestore()
  }
  return {
    element,
    mismatches,
    unmount: () => {
      app.unmount()
      element.remove()
    },
  }
}
