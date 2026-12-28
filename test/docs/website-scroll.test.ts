// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { scrollPlace } from '../../website/utils/scroll-place'
import { read } from './helpers'

afterEach(() => {
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

describe('a link to a heading', () => {
  it.each([['auto', 144], ['20px', 164]])('leaves the header its room when scroll-padding-top is %s', (scrollPaddingTop, top) => {
    document.body.innerHTML = '<h3 id="rate_limited"></h3>'
    vi.stubGlobal('getComputedStyle', (el: Element) => el === document.documentElement ? { scrollPaddingTop } : { scrollMarginTop: '144px' })
    expect(scrollPlace('#rate_limited', null)).toEqual({ el: document.getElementById('rate_limited'), top })
  })

  // The router hands the hash over decoded, so a % in it is only a %.
  it('finds a heading with a percent sign in its name', () => {
    document.body.innerHTML = '<h3 id="100%"></h3>'
    vi.stubGlobal('getComputedStyle', () => ({ scrollPaddingTop: '0px', scrollMarginTop: '0px' }))
    expect(scrollPlace('#100%', null)).toEqual({ el: document.getElementById('100%'), top: 0 })
  })

  it('opens the page at its top when the heading is gone', () => {
    expect(scrollPlace('#gone', null)).toEqual({ left: 0, top: 0 })
  })

  it('goes back to where the reader left the page', () => {
    expect(scrollPlace('#rate_limited', { left: 0, top: 900 })).toEqual({ left: 0, top: 900 })
  })
})

describe('a page change', () => {
  // `app.viewTransition` only sets the default: Nuxt adds the plugin for the experimental flag.
  it('is a view transition, which carries a title across', () => {
    expect(read('website/nuxt.config.ts')).toMatch(/^ {2}experimental: \{ viewTransition: true \},$/m)
  })
})
