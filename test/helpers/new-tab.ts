import { expect, vi } from 'vitest'

/** A tab as `window.open('', '_blank')` answers with it: blank and tied to this page, until the opener cuts the tie and sends it on. */
interface NewTab {
  opener: unknown
  location: { href: string }
}

const tabs = new WeakMap<object, NewTab>()

/**
 * Answer `window.open` with a blank tab of the test's own, so nothing loads:
 * the DOM a test runs in would fetch the address the tab is sent to. Restore
 * it with `vi.restoreAllMocks()`.
 */
export function stubNewTab() {
  const tab: NewTab = { opener: window, location: { href: '' } }
  const open = vi.spyOn(window, 'open').mockReturnValue(tab as unknown as Window)
  tabs.set(open, tab)
  return open
}

/** One new tab: opened blank, cut from this page, then sent to `url`. */
export function expectOpenedInNewTab(open: ReturnType<typeof stubNewTab>, url: string): void {
  expect(open.mock.calls).toEqual([['', '_blank']])
  expect(tabs.get(open)).toEqual({ opener: null, location: { href: url } })
}
