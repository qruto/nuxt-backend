import type { NuxtDevtoolsHostClient } from '@nuxt/devtools-kit/types'
import { CLIENT_CONTEXT_KEY, getDevToolsRpcClient, type DevToolsClientContext } from '@vitejs/devtools-kit/client'
import { RPC_NAMESPACE } from '../../../src/devtools/rpc-types'
import type { ClientFunctions, DevtoolsServerInfo } from '../../../src/devtools/rpc-types'
import { createPanelStore, type PanelRpc, type PanelState } from './store'

// How long to keep polling for the inspected page before declaring its bridge
// absent — the app plugin may attach it as late as `app:mounted`.
const BRIDGE_RETRY_INTERVAL = 300
const BRIDGE_RETRY_LIMIT = 10

/** The base module's own dock: connection, live queries, auth state, logs. */
const CONNECTION_DOCK = 'nuxt-convex-module'

const store = createPanelStore()
let initialized = false

/** What the inspected page keeps on its window. */
interface Inspected {
  /** The app, as Nuxt DevTools sees it. */
  host?: NuxtDevtoolsHostClient
  /** This package's bridge. */
  bridge?: { version?: number }
  /** The viewer the docks are in. */
  viewer?: DevToolsClientContext
}

/** The page that holds this iframe; empty when the panel is open somewhere else. */
function inspected(): Inspected {
  try {
    const page = window.parent as unknown as Record<string, unknown>
    return { host: page.__NUXT_DEVTOOLS_HOST__, bridge: page.__NUXT_BACKEND_DEVTOOLS__, viewer: page[CLIENT_CONTEXT_KEY] } as Inspected
  }
  catch {
    return {}
  }
}

/** The dev server's half of the RPC, once the developer has let this browser in: DevTools asks once per project. */
async function connectServer() {
  const client = await getDevToolsRpcClient()
  const { rpc } = client.scope(RPC_NAMESPACE)
  rpc.register({ name: 'onInfo' satisfies keyof ClientFunctions, type: 'event', handler: (info: DevtoolsServerInfo) => store.receiveInfo(info) })
  await client.ensureTrusted(0)
  return rpc
}

/** Follow the inspected page: its colour scheme, and the bridge its plugin attaches. */
function connectPage(attempt = 1): void {
  const { host, bridge } = inspected()
  if (host && bridge) {
    followColorMode(host)
    store.attachBridge(bridge)
    return
  }
  if (attempt < BRIDGE_RETRY_LIMIT) {
    setTimeout(connectPage, BRIDGE_RETRY_INTERVAL, attempt + 1)
    return
  }
  store.bridgeMissing()
  if (!host) return
  followColorMode(host)
  // A cold dev server can mount the app after the panel gave up, and the
  // plugin's last try is on `app:mounted` — look once more then.
  host.nuxt.hook('app:mounted', () => {
    const { bridge: late } = inspected()
    if (late) store.attachBridge(late)
  })
}

/** DevTools leaves a dock's own page alone, so the panel takes the app's scheme itself. */
function followColorMode(host: NuxtDevtoolsHostClient): void {
  const apply = () => document.documentElement.classList.toggle('dark', host.app.colorMode.value === 'dark')
  apply()
  host.hooks.hook('host:update:reactivity', apply)
}

/** Panel-wide reactive state, connecting to the dev server and the inspected page on first use. */
export function usePanelState(): PanelState {
  if (!initialized) {
    initialized = true
    const server = connectServer()
    // The Overview asks as it mounts: a call made before the connection waits for it.
    store.connect(new Proxy({} as PanelRpc, { get: (_, name: string) => async (...args: unknown[]) => (await server).call(name, ...args) }))
    void store.refresh()
    connectPage()
  }
  return store.state
}

/** The panel's actions (see `createPanelStore`). */
export function usePanel() {
  return store
}

/**
 * Open a backend source file (e.g. `backend.ts`) in the editor, through the
 * dev server's own open-in-editor endpoint. The name is resolved inside the
 * functions directory first; nothing else can be opened.
 */
export async function openBackendFile(file: string): Promise<void> {
  const filepath = await store.resolveSource(file)
  // fallow-ignore-next-line security-sinks -- a same-origin path on the panel's own dev server; the file is resolved server-side inside the functions directory; verified 2026-09-27
  if (filepath) await fetch(`/__open-in-editor?file=${encodeURIComponent(filepath)}`)
}

/** Switch DevTools to the base module's tab: connection, live queries, auth state, logs. */
export function openConnectionTab(): void {
  void inspected().viewer?.docks.switchEntry(CONNECTION_DOCK)
}

/** Copy text (fix-hint commands, URLs) to the clipboard; quiet on denial. */
export async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text)
  }
  catch {
    // Clipboard access can be denied inside the iframe — nothing to recover.
  }
}
