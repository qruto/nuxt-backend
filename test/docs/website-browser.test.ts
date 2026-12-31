import { describe, expect, it } from 'vitest'
import { pageFailures } from '../../scripts/check-website-browser.mjs'
import { read } from './helpers'
import { ENGINES } from '../e2e/helpers/browser'

// CI opens the built site in a browser (scripts/check-website-browser.mjs):
// a policy that blocks a page's own scripts leaves good HTML that never
// starts, which no check that reads files sees.

describe('the browser check', () => {
  it('fails a page that did not start, shows the error page or had a script blocked', () => {
    expect(pageFailures('/', { started: true, blocked: [] })).toEqual([])
    expect(pageFailures('/', { started: false, blocked: [] })).toEqual(['/: the app did not start'])
    expect(pageFailures('/', { started: true, error: '500 Failed', blocked: ['script-src-elem blocked /_nuxt/a.js'] })).toHaveLength(2)
  })

  it('fails a page rendered at build time with \'strict-dynamic\', even one that starts', () => {
    expect(pageFailures('/', { started: true, blocked: [], policy: 'script-src \'self\' \'sha256-abc=\'' })).toEqual([])
    expect(pageFailures('/', { started: true, blocked: [], policy: 'script-src \'self\' \'strict-dynamic\' \'sha256-abc=\'' })).toHaveLength(1)
  })

  it('leaves no icon out of the bundle that only the navigation names', () => {
    const [, patterns] = /scan: \{ globInclude: (\[.*\]) \}/.exec(read('website/nuxt.config.ts'))!
    expect(patterns).toContain('**/.navigation.yml')
  })

  it('runs in CI on the built site, in every engine people browse with', () => {
    const ci = read('.github/workflows/ci.yml')
    const check = ci.slice(ci.indexOf('run: ./node_modules/.bin/nuxt build website')).match(/for browser in (.*); do\n\s+node scripts\/check-website-browser\.mjs --browser "\$browser"/)
    expect(check?.[1]?.split(' ')).toEqual([...ENGINES])
  })
})
