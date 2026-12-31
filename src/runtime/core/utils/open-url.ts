import { diagnostics } from './diagnostics'

/** A host that is this machine: where a development deployment or a provider's local stand-in answers over plain `http:`. */
function isLocalHost(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]' || hostname.endsWith('.localhost')
}

/**
 * Whether a destination may be opened: `https:` anywhere, a page of the app
 * itself whatever it is served over, and in development `http:` on this
 * machine. Never `javascript:`, `data:` or any other scheme, and in
 * production never another site over plain `http:`.
 */
function mayOpen(target: URL, page: URL): boolean {
  if (target.protocol === 'https:') return true
  if (target.protocol !== 'http:') return false
  return target.origin === page.origin || (diagnostics.enabled && isLocalHost(target.hostname))
}

/**
 * Open a URL the deployment handed back — a checkout, a customer portal, an
 * invoice — in a new tab, or in place with `redirect`. The URL arrives after
 * a round trip, when a browser may no longer count the click that asked for
 * it and blocks the tab (`window.open` answers `null`): it then opens in
 * place, rather than nowhere.
 *
 * The new tab opens blank, loses its `opener`, and only then goes to the
 * address, so the page it loads cannot reach back into the app. (Asking
 * `window.open` for `noopener` would do the same, but it answers `null`
 * for a tab that did open, which reads as a blocked one.) Every browser lets
 * a page set `opener`; where it stays set, the tab is closed and the address
 * is not opened at all, since `redirect` was not asked for.
 *
 * Those URLs come from the billing provider through the app's own actions,
 * never from the page, but the browser does not know that: see `mayOpen`
 * for what is opened. Anything else is dropped, and development says so.
 */
export function openUrl(url: string, options: { redirect?: boolean } = {}): void {
  if (typeof window === 'undefined') return
  let target: URL
  try {
    target = new URL(url, window.location.href)
  }
  catch {
    return
  }
  if (!mayOpen(target, new URL(window.location.href))) {
    if (diagnostics.enabled) console.warn(`[nuxt-backend] openUrl(): ${target.protocol}//${target.host} was not opened: only https: links, the app's own pages and, in development, http: on this machine are.`)
    return
  }
  if (!options.redirect) {
    const tab = window.open('', '_blank')
    if (tab) {
      Reflect.set(tab, 'opener', null)
      if (tab.opener !== null) {
        // The tab could reach back into the app: open nothing rather than that.
        tab.close()
        if (diagnostics.enabled) console.warn(`[nuxt-backend] openUrl(): ${target.protocol}//${target.host} was not opened: the new tab kept its opener. Pass { redirect: true } to open it in place.`)
        return
      }
      // fallow-ignore-next-line security-sinks -- provider-issued destination, scheme-checked above; verified 2026-12-10
      tab.location.href = target.href
      return
    }
  }
  // fallow-ignore-next-line security-sinks -- provider-issued destination, scheme-checked above; verified 2026-12-10
  window.location.href = target.href
}

/** The schemes a browser would run or show itself, in the page's own name. */
const OWN_SCHEMES: ReadonlySet<string> = new Set(['about:', 'blob:', 'data:', 'file:', 'filesystem:', 'javascript:', 'vbscript:', 'view-source:'])

/**
 * Send the person on to another program that waits for their answer: a page
 * of its own, a port on this device, or a desktop app's own scheme
 * (`cursor://…`). Back in the browser's history skips the page they leave,
 * whose request is answered. The backend named the address, and refuses the
 * same schemes; one a browser would run is dropped here too.
 */
export function leaveTo(url: string): void {
  if (typeof window === 'undefined' || !URL.canParse(url)) return
  if (OWN_SCHEMES.has(new URL(url).protocol)) return
  // fallow-ignore-next-line security-sinks -- an address the backend checked against the ones the program listed, scheme-checked above; verified 2026-12-31
  window.location.replace(url)
}
