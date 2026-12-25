import type { Nuxt } from '@nuxt/schema'
import type { NUXT_DEVTOOLS_GROUP_ID } from '@nuxt/devtools-kit'
import type { ClientFunctions, DevtoolsServerInfo, ServerFunctions } from './rpc-types'
import { logger } from '../nuxt/logger'
import { proxyDevtoolsPanel, serveDevtoolsPanel } from './serve'

export interface DevtoolsRegistration {
  tab: { name: string, title: string, icon: string }
  /** Route the panel is served under. */
  route: string
  /** The built panel to serve; `null` proxies to the panel's dev server. */
  staticDir: string | null
  /** The panel dev server's port (`pnpm dev:devtools-client`). */
  proxyPort: number
  rpc: { namespace: string, functions: ServerFunctions }
}

/** Server-to-panel calls. No-ops until DevTools is ready. */
export interface DevtoolsHandle {
  broadcast: {
    onInfo(info: DevtoolsServerInfo): void
  }
}

/** The dock group of Nuxt DevTools' own tabs. The kit's constant, by type: nothing here loads the kit. */
const NUXT_GROUP: typeof NUXT_DEVTOOLS_GROUP_ID = 'nuxt'

/**
 * Wire the panel into Nuxt DevTools 4: serve it, register its dock, answer
 * its calls.
 *
 * All of it goes through the `devtools:ready` hook that DevTools calls with
 * its context, so `@nuxt/devtools-kit` is a type-only dependency and never
 * ships to production installs. DevTools 3 has no such hook: there the
 * terminal says which version the tab needs.
 */
export function registerDevtools(nuxt: Nuxt, registration: DevtoolsRegistration): DevtoolsHandle {
  const { tab, route, staticDir, proxyPort } = registration
  if (staticDir) serveDevtoolsPanel(nuxt, route, staticDir)
  else proxyDevtoolsPanel(nuxt, route, proxyPort)

  let push: ((info: DevtoolsServerInfo) => void) | undefined
  nuxt.hook('devtools:ready', (devtools) => {
    const { rpc } = devtools.scope(registration.rpc.namespace)
    for (const [name, handler] of Object.entries(registration.rpc.functions)) rpc.register({ name, type: 'action', handler })
    // Every open page hears a broadcast; only this panel has the function, and none answers.
    push = info => void rpc.broadcast({ method: 'onInfo' satisfies keyof ClientFunctions, args: [info], event: true, optional: true })

    devtools.docks.register({
      id: tab.name,
      title: tab.title,
      icon: tab.icon,
      type: 'iframe',
      url: route,
      groupId: NUXT_GROUP,
      // Beside the server tabs (routes, tasks, storage) rather than among the modules'.
      category: 'server',
    })
  })
  nuxt.hook('devtools:initialized', ({ version }) => {
    if (Number.parseInt(version) < 4) logger.warn(`The Backend tab needs Nuxt DevTools 4, and this app has ${version}. Update \`@nuxt/devtools\` to see it.`)
  })

  return { broadcast: { onInfo: info => push?.(info) } }
}
