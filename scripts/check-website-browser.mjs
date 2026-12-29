#!/usr/bin/env node
// Opens the built site in a real browser and fails when a page does not
// start there. The other website checks read files and responses, and a
// browser can still refuse a page they pass: a Content Security Policy
// that blocks the page's own scripts leaves good HTML that does nothing, or
// turns into Nuxt's error page.
//
// - The homepage, a docs page (both rendered at build time) and the
//   playground (rendered on request) each load, start the app, and stay off
//   the error page.
// - A visitor keeps the policy of the page they came in on, so links are
//   followed from each prerendered one: a docs page to the next, and the
//   homepage to the playground and from there to sign-in. Each opens in the
//   running app, with no reload.
// - The policy blocks no script on the way, inline handlers included, and no
//   icon: one that the build did not bundle is asked for at Iconify's API,
//   which the policy refuses, and its place stays empty.
// - No page rendered at build time has `'strict-dynamic'` in its policy, even
//   one that starts (see `pageFailures`).
//
//   node scripts/check-website-browser.mjs                      a build: serves website/.output
//   node scripts/check-website-browser.mjs --origin <url>       a live site
//   … --browser firefox|webkit, --executable <path>             another browser than playwright-core's Chromium
//
// Run after `nuxt build website`. It needs playwright-core's Chromium:
// `pnpm exec playwright-core install --only-shell chromium`. Against a build,
// requests to any other host are refused: the build names a stand-in backend.

import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import * as playwright from 'playwright-core'
import { serveBuild } from './lib/serve-website.mjs'

const PUBLIC = 'website/.output/public'

/** The visits: where each starts, then the links to follow from there. */
const VISITS = [
  { from: '/', links: ['/playground', '/login'] },
  { from: '/docs/start', links: ['/docs/start/quickstart'] },
  { from: '/playground', links: [] },
]

/** How long a page may take to start, in milliseconds: a CI runner is slow, a page that never starts waits it out. */
const START_TIMEOUT = 30_000

/** Runs in the page before its own scripts: keeps what the policy blocks, across the app's own navigations. */
function recordBlocked() {
  window.__blocked = []
  addEventListener('securitypolicyviolation', (event) => {
    if (event.disposition === 'enforce') window.__blocked.push(`${event.effectiveDirective} blocked ${event.blockedURI || 'a script'}`)
  }, true)
}

/** What the page shows: whether the app runs, the error it shows, what was blocked. */
function readPage() {
  const app = document.querySelector('#__nuxt')?.__vue_app__
  const nuxt = app?.config.globalProperties.$nuxt
  const error = nuxt?.payload.error
  return {
    started: Boolean(nuxt) && !nuxt.isHydrating,
    error: error ? `${error.statusCode ?? error.status ?? ''} ${error.message ?? ''}`.trim() : undefined,
    blocked: [...new Set(window.__blocked)].filter(line => line.startsWith('script-src') || line.includes('iconify')),
    // Only a page rendered at build time has its policy in the HTML.
    policy: document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.content,
  }
}

/**
 * What is wrong with a page, from `readPage`. `'strict-dynamic'` in the policy
 * of a page rendered at build time fails even when the page starts: Chrome
 * then refuses what its entry file imports, unless the page happens to preload
 * that file, which depends on how the build splits the code.
 */
export function pageFailures(where, { started, error, blocked, policy }) {
  return [
    ...(started ? [] : [`${where}: the app did not start`]),
    ...(error === undefined ? [] : [`${where}: shows the error page (${error})`]),
    ...blocked.map(line => `${where}: ${line}`),
    ...(policy?.includes('\'strict-dynamic\'') ? [`${where}: rendered at build time with 'strict-dynamic' in its policy`] : []),
  ]
}

/** Waits until the page has started (or never will) and its late scripts have loaded, then reads it. */
async function settled(page) {
  await page.waitForFunction(() => {
    const nuxt = document.querySelector('#__nuxt')?.__vue_app__?.config.globalProperties.$nuxt
    return nuxt && (!nuxt.isHydrating || nuxt.payload.error)
  }, undefined, { timeout: START_TIMEOUT }).catch(() => {})
  // What loads once the page is idle. A live connection never goes idle, so this only waits so long.
  await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {})
  return page.evaluate(readPage)
}

/** The file a page was prerendered to, as `/a/index.html` or `/a.html`; `undefined` for a page rendered on request. */
function prerendered(path) {
  return [`${path}/index.html`, `${path}.html`].map(name => join(PUBLIC, name)).find(file => existsSync(file))
}

/**
 * Opens a prerendered page as the live host serves it: its file, under the
 * headers the server sends for it. The built Node server does not look for
 * `/a.html`, and would render the page again, with a nonce the file has not.
 */
async function servePage(route) {
  const request = route.request()
  const file = request.resourceType() === 'document' ? prerendered(new URL(request.url()).pathname) : undefined
  if (!file) return route.continue()
  await route.fulfill({ response: await route.fetch(), path: file })
}

/** Opens `from`, follows `links`, and returns what failed. */
async function visit(browser, origin, { from, links }, { live }) {
  const context = await browser.newContext()
  try {
    await context.addInitScript(recordBlocked)
    if (!live) {
      await context.route(url => url.origin === origin, servePage)
      await context.route(url => url.origin !== origin, route => route.abort())
    }
    const page = await context.newPage()
    await page.goto(`${origin}${from}`, { waitUntil: 'load' })
    const failures = pageFailures(from, await settled(page))
    // A link followed by a page that does not run is a plain page load, which proves nothing.
    if (failures.length) return failures
    let where = from
    for (const to of links) {
      where = `${where} → ${to}`
      await page.evaluate(() => {
        window.__sameDocument = true
      })
      const link = page.locator(`a[href="${to}"]:visible`).first()
      try {
        await link.click({ timeout: 10_000 })
        await page.waitForURL(url => url.pathname === to, { timeout: START_TIMEOUT })
      }
      catch (error) {
        return [...failures, `${where}: the link did not open the page (${error.message.split('\n')[0]})`]
      }
      failures.push(...pageFailures(where, await settled(page)))
      if (!await page.evaluate(() => window.__sameDocument)) failures.push(`${where}: the page was loaded again instead of opening in the app`)
      if (failures.length) return failures
    }
    return failures
  }
  finally {
    await context.close()
  }
}

async function main() {
  const { values } = parseArgs({ options: { origin: { type: 'string' }, browser: { type: 'string', default: 'chromium' }, executable: { type: 'string' } } })
  const browser = await playwright[values.browser].launch({ executablePath: values.executable })
  const name = `${values.browser} ${browser.version()}`
  const site = values.origin ?? 'the built site'
  try {
    const check = async (origin, live) => {
      const failures = []
      for (const steps of VISITS) failures.push(...await visit(browser, origin, steps, { live }))
      return failures
    }
    const failures = values.origin ? await check(new URL(values.origin).origin, true) : await serveBuild(origin => check(origin, false))
    if (failures.length) {
      console.error(`${site} in ${name}: ${failures.length} failed\n${failures.map(line => `  ✗ ${line}`).join('\n')}`)
      process.exitCode = 1
      return
    }
    console.log(`${site} in ${name}: the homepage, the docs and the playground start, their links open in the app, and the policy blocks no script and no icon.`)
  }
  finally {
    await browser.close()
  }
}

if (import.meta.main) await main()
