import { globSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { diagnostics } from '../../src/runtime/core/utils/diagnostics'
import { leaveTo, openUrl } from '../../src/runtime/core/utils/open-url'

// The `unit` project runs in Node, so there is no `window` until a test puts
// one there: the SSR guard is the default, and the browser branches see only
// the members the helper touches.
type Tab = { opener: unknown, location: { href: string } }
function stubWindow(href = 'https://app.test/billing') {
  const tabs: Tab[] = []
  const win = {
    location: { href },
    tabs,
    /** `null` while the browser blocks new tabs. */
    blocked: false,
    open: vi.fn<(url: string, target: string) => Tab | null>(() => {
      if (win.blocked) return null
      const tab: Tab = { opener: win, location: { href: 'about:blank' } }
      tabs.push(tab)
      return tab
    }),
  }
  vi.stubGlobal('window', win)
  return win
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  diagnostics.enabled = false
})

describe('openUrl', () => {
  it('does nothing without a window (SSR)', () => {
    expect(typeof window).toBe('undefined')
    expect(() => openUrl('https://polar.test/checkout')).not.toThrow()
    expect(() => openUrl('https://polar.test/checkout', { redirect: true })).not.toThrow()
  })

  it('opens an https destination in a new tab by default: blank first, cut from the opener, then sent on', () => {
    const win = stubWindow()
    openUrl('https://polar.test/checkout?session=abc')
    // Never the address itself: the tab must lose its opener before it loads the page.
    expect(win.open.mock.calls).toEqual([['', '_blank']])
    expect(win.tabs).toEqual([{ opener: null, location: { href: 'https://polar.test/checkout?session=abc' } }])
    expect(win.location.href).toBe('https://app.test/billing')
  })

  it('closes a tab whose opener stays set, and opens the address nowhere: the page could reach back into the app', () => {
    const win = stubWindow()
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const close = vi.fn()
    const tab = Object.defineProperty({ location: { href: 'about:blank' }, close }, 'opener', { get: () => win })
    win.open.mockReturnValue(tab as unknown as Tab)
    for (const development of [false, true]) {
      diagnostics.enabled = development
      expect(() => openUrl('https://polar.test/checkout')).not.toThrow()
    }
    expect(close).toHaveBeenCalledTimes(2)
    expect(tab.location.href).toBe('about:blank')
    expect(win.location.href).toBe('https://app.test/billing')
    // Development says why; production says nothing.
    expect(warned).toHaveBeenCalledTimes(1)
    expect(warned.mock.calls[0]![0]).toContain('kept its opener')
  })

  it('navigates in place when the browser blocks the new tab, as it may once the click is long past', () => {
    const win = stubWindow()
    win.blocked = true
    openUrl('https://polar.test/invoice.pdf')
    expect(win.open.mock.calls).toEqual([['', '_blank']])
    expect(win.tabs).toEqual([])
    expect(win.location.href).toBe('https://polar.test/invoice.pdf')
  })

  it('navigates in place with redirect, resolving app-relative paths against the page', () => {
    const win = stubWindow()
    openUrl('/settings/billing', { redirect: true })
    expect(win.location.href).toBe('https://app.test/settings/billing')
    openUrl('https://polar.test/portal', { redirect: true })
    expect(win.location.href).toBe('https://polar.test/portal')
    expect(win.open).not.toHaveBeenCalled()
  })

  it('refuses another site over plain http, in both modes, in production', () => {
    const win = stubWindow()
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {})
    for (const url of ['http://polar.test/portal', 'http://localhost:3210/invoice.pdf', 'http://127.0.0.1:3210/invoice.pdf', 'http://app.test.evil.example/billing']) {
      openUrl(url)
      openUrl(url, { redirect: true })
    }
    expect(win.open).not.toHaveBeenCalled()
    expect(win.location.href).toBe('https://app.test/billing')
    // Production says nothing: there is no developer to tell.
    expect(warned).not.toHaveBeenCalled()
  })

  it('opens http on this machine in development, where a local deployment answers, and still no other http site', () => {
    const win = stubWindow()
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {})
    diagnostics.enabled = true
    for (const url of ['http://localhost:3210/invoice.pdf', 'http://127.0.0.1:3210/invoice.pdf', 'http://[::1]:3210/invoice.pdf', 'http://backend.localhost/invoice.pdf']) {
      openUrl(url, { redirect: true })
      expect(win.location.href, url).toBe(url)
    }
    expect(warned).not.toHaveBeenCalled()

    win.location.href = 'https://app.test/billing'
    for (const url of ['http://polar.test/portal', 'http://localhost.evil.example/portal', 'http://evil-localhost/portal']) {
      openUrl(url)
      openUrl(url, { redirect: true })
    }
    expect(win.open).not.toHaveBeenCalled()
    expect(win.location.href).toBe('https://app.test/billing')
    // Development says which link went nowhere, and why.
    expect(warned).toHaveBeenCalledTimes(6)
    expect(warned.mock.calls[0]![0]).toContain('[nuxt-backend] openUrl(): http://polar.test was not opened')
  })

  it('opens a page of the app itself over whatever the app is served on', () => {
    const win = stubWindow('http://intranet.example:8080/billing')
    openUrl('/settings/billing', { redirect: true })
    expect(win.location.href).toBe('http://intranet.example:8080/settings/billing')
    // Same host, another port: another origin.
    openUrl('http://intranet.example:9090/settings', { redirect: true })
    expect(win.location.href).toBe('http://intranet.example:8080/settings/billing')
  })

  it('drops every scheme that is no page, in both modes and both builds', () => {
    const win = stubWindow()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    for (const development of [false, true]) {
      diagnostics.enabled = development
      for (const url of [
        'javascript:alert(1)',
        'JaVaScRiPt:alert(1)',
        ' javascript:alert(1)',
        'data:text/html,<script>alert(1)</script>',
        'vbscript:MsgBox(1)',
        'file:///etc/passwd',
        'blob:https://app.test/0b3c',
      ]) {
        openUrl(url)
        openUrl(url, { redirect: true })
      }
    }
    expect(win.open).not.toHaveBeenCalled()
    expect(win.location.href).toBe('https://app.test/billing')
  })

  it('drops what the URL parser rejects', () => {
    const win = stubWindow()
    for (const url of ['http://[', 'https://exa mple.com']) {
      expect(() => openUrl(url)).not.toThrow()
      expect(() => openUrl(url, { redirect: true })).not.toThrow()
    }
    expect(win.open).not.toHaveBeenCalled()
    expect(win.location.href).toBe('https://app.test/billing')
  })
})

describe('the one opener', () => {
  // A provider link is https and cut from its opener only if nothing else in
  // the browser runtime opens a page: every link goes through openUrl.
  it('is the only code in the runtime that opens a tab or sends the page elsewhere', () => {
    const runtime = fileURLToPath(new URL('../../src/runtime/', import.meta.url))
    const opens = /\bwindow\.open\(|\blocation\.(?:href\s*=(?!=)|assign\(|replace\()/
    const found = globSync('**/*.{ts,vue}', { cwd: runtime })
      // POSIX separators, so the exclusions read the same on Windows.
      .map(file => file.replaceAll('\\', '/'))
      .filter(file => !file.endsWith('core/utils/open-url.ts') && !file.startsWith('server/'))
      .filter(file => opens.test(readFileSync(runtime + file, 'utf8')))
    expect(found).toEqual([])
  })
})

describe('leaveTo', () => {
  /** A page whose `location.replace` is watched. */
  function stubReplace() {
    const replace = vi.fn<(url: string) => void>()
    vi.stubGlobal('window', { location: { href: 'https://app.test/connect', replace } })
    return replace
  }

  it('does nothing without a window (SSR)', () => {
    expect(() => leaveTo('https://claude.ai/callback')).not.toThrow()
  })

  // A program waits at an address of its own kind: a site, a port on this device, an app's scheme.
  it.each(['https://claude.ai/callback?code=c1', 'http://127.0.0.1:4127/callback?code=c1', 'cursor://anysphere.cursor-mcp/oauth?code=c1'])('goes to %s in place of the page it leaves', (url) => {
    const replace = stubReplace()
    leaveTo(url)
    expect(replace.mock.calls).toEqual([[url]])
  })

  it.each(['javascript:alert(1)', 'JavaScript:alert(1)', ' javascript:alert(1)', 'data:text/html,<script>1</script>', 'blob:https://app.test/1', 'file:///etc/hosts', 'about:blank', 'view-source:https://app.test', '/callback', ''])('never goes to %j: the browser would run or show it itself, or it is no address', (url) => {
    const replace = stubReplace()
    leaveTo(url)
    expect(replace).not.toHaveBeenCalled()
  })
})
