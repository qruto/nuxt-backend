#!/usr/bin/env node
// Opens the built site in a real browser and fails when a page does not
// start there. The other website checks read files and responses, and a
// browser can still refuse a page they pass: a Content Security Policy
// that blocks the page's own scripts leaves good HTML that does nothing, or
// turns into Nuxt's error page.
//
// - The homepage and a docs page each load, start the app, and stay off the
//   error page.
// - A visitor keeps the policy of the page they came in on, so links are
//   followed from each: a docs page to the next, and the homepage to the
//   playground's page and on. Each opens in the running app, with no reload.
// - The policy blocks no script on the way, inline handlers included, and no
//   icon: one that the build did not bundle is asked for at Iconify's API,
//   which the policy refuses, and its place stays empty.
// - What a reader works answers: on a phone the "On this page" drawer goes to
//   the heading tapped in it, and what is typed right after the search's
//   shortcut is in its field, the first letters included. On the homepage the
//   tab picked before the page is alive stays the one picked.
// - The narrowest phone has the whole header on its screen, the assistant's key
//   included: only a build has that one, so no dev server shows it missing.
// - The header's menus and the search bring no style sheet with them: the
//   browser lays the whole page out again for one, in the frame the menu
//   should open in (website/components/IconsAhead.vue).
// - No page rendered at build time has `'strict-dynamic'` in its policy, even
//   one that starts (see `pageFailures`).
//
//   node scripts/check-website-browser.mjs                      a build: serves website/.output
//   node scripts/check-website-browser.mjs --origin <url>       a live site
//   … --browser firefox|webkit, --executable <path>             another browser than playwright-core's Chromium
//
// Run after `nuxt build website`. It needs playwright-core's Chromium:
// `pnpm exec playwright-core install --only-shell chromium`. Against a build,
// requests to any other host are refused.

import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import * as playwright from 'playwright-core'
import { serveBuild } from './lib/serve-website.mjs'

const PUBLIC = 'website/.output/public'

/** The visits: where each starts, then the links to follow from there. */
const VISITS = [
  { from: '/', links: ['/docs/start/playground', '/docs/start'] },
  { from: '/docs/start', links: ['/docs/start/quickstart'] },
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
  // What loads once the page is idle.
  await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {})
  return page.evaluate(readPage)
}

/** The path of the file a page was prerendered to, `/a/index.html` or `/a.html`; `undefined` for a page rendered on request. */
function prerendered(path) {
  return [`${path}/index.html`, `${path}.html`].find(file => existsSync(join(PUBLIC, file)))
}

/** A policy, or a page that carries one, without the rule that sends its requests to https. */
const plainHttp = text => text.replace(/;?\s*upgrade-insecure-requests(?=[;"]|$)/, '')

/**
 * Opens a prerendered page as the live host serves it: its file, under the
 * headers the server sends for it. The built Node server does not look for
 * `/a.html`, and would render the page again, with a nonce the file has not.
 *
 * One rule of its policy is left out, in the header and the page's `<meta>`:
 * `upgrade-insecure-requests` changes nothing on the live host, which is all
 * https, and here WebKit would ask for every file at an https:// address
 * nothing answers.
 */
async function servePage(route) {
  const request = route.request()
  const url = new URL(request.url())
  const file = request.resourceType() === 'document' ? prerendered(url.pathname) : undefined
  if (!file) return route.continue()
  const [response, page] = await Promise.all([route.fetch(), route.fetch({ url: `${url.origin}${file}` })])
  const headers = Object.fromEntries(Object.entries(response.headers()).map(([name, value]) => [name, name === 'content-security-policy' ? plainHttp(value) : value]))
  await route.fulfill({ response, headers, body: plainHttp(await page.text()) })
}

/** Runs `use` on a page of its own, which reads a build as the live host serves it and nothing from any other host. */
async function withPage(browser, origin, { live, ...options }, use) {
  const context = await browser.newContext(options)
  try {
    await context.addInitScript(recordBlocked)
    if (!live) {
      await context.route(url => url.origin === origin, servePage)
      await context.route(url => url.origin !== origin, route => route.abort())
    }
    return await use(await context.newPage())
  }
  finally {
    await context.close()
  }
}

/** Opens `from`, follows `links`, and returns what failed. */
function visit(browser, origin, { from, links }, { live }) {
  return withPage(browser, origin, { live }, async (page) => {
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
  })
}

/** The docs page the controls are tried on: it has headings. */
const CONTROLS_PAGE = '/docs/start/quickstart'

/** Taps a heading in a phone's contents drawer: the drawer closes, and the heading is on screen and stays there, with the focus in it. */
async function contentsDrawer(page) {
  await page.getByRole('button', { name: 'On this page' }).tap()
  const link = page.getByRole('dialog').locator('a[href^="#"]').nth(3)
  const heading = decodeURIComponent((await link.getAttribute('href')).slice(1))
  await link.tap({ timeout: 5000 })
  await page.getByRole('dialog').waitFor({ state: 'hidden', timeout: 5000 })
  await page.waitForFunction((id) => {
    const element = document.getElementById(id)
    const { top } = element.getBoundingClientRect()
    return element.contains(document.activeElement) && top >= 0 && top < innerHeight / 2
  }, heading, { timeout: 5000 })
}

/** Types right after the search's shortcut, before its field is there to take the keys. */
async function searchTyping(page) {
  const word = 'credits'
  // The key the page listens for follows the browser it sees, not this machine: Playwright's WebKit says it is a Mac everywhere.
  const mac = await page.evaluate(() => navigator.userAgent.includes('Macintosh'))
  await page.keyboard.press(mac ? 'Meta+k' : 'Control+k')
  await page.keyboard.type(word, { delay: 40 })
  const field = page.getByRole('dialog').getByRole('textbox').or(page.getByRole('dialog').getByRole('combobox')).first()
  await field.waitFor({ timeout: 10_000 })
  await page.waitForFunction(() => document.activeElement?.matches('[role=dialog] input'), undefined, { timeout: 5000 })
  const value = await field.inputValue()
  if (value !== word) throw new Error(`typed "${word}", and the field has "${value}"`)
}

/** Opens the search and each of the header's menus on the homepage, and looks for a style that came with one. */
async function menusDrawnAhead(page) {
  await page.goto(new URL('/', page.url()).href, { waitUntil: 'load' })
  await settled(page)
  await page.evaluate(() => {
    globalThis.lateStyles = []
    new MutationObserver((changes) => {
      for (const { addedNodes } of changes) {
        for (const node of addedNodes) if (node.nodeName === 'STYLE') globalThis.lateStyles.push(node.textContent.slice(0, 60))
      }
    }).observe(document.head, { childList: true })
  })
  const controls = page.locator('header :is([aria-haspopup=menu], [aria-haspopup=dialog]):visible')
  const count = await controls.count()
  if (count < 3) throw new Error(`the header has ${count} controls that open something, not the search and two menus`)
  for (let at = 0; at < count; at++) {
    await controls.nth(at).click()
    const opened = page.locator('[role=menu], [role=dialog]').first()
    await opened.waitFor({ timeout: 10_000 })
    await page.waitForTimeout(300)
    await page.keyboard.press('Escape')
    await opened.waitFor({ state: 'detached', timeout: 5000 })
  }
  const late = await page.evaluate(() => globalThis.lateStyles)
  if (late.length) throw new Error(`${late.length} styles came with a menu: ${late.join(', ')}`)
}

/** Picks the agent's tab on the first screen while the page is still markup, and looks which one is open once it runs. */
async function tabPickedEarly(page) {
  await page.addInitScript(() => {
    const watch = new MutationObserver(() => {
      const tab = document.querySelector('[name=way][value=agent]')
      if (!tab) return
      watch.disconnect()
      tab.click()
    })
    watch.observe(document, { childList: true, subtree: true })
  })
  await page.goto(new URL('/', page.url()).href, { waitUntil: 'load' })
  await settled(page)
  const open = await page.evaluate(() => document.querySelector('[name=way]:checked')?.value)
  if (open !== 'agent') throw new Error(`picked "agent", and "${open}" is open`)
}

/**
 * Looks for a control of the header that is past the edge of the screen, or a
 * page wider than it. A control has to stop 4px short of the edge: the letters
 * beside it are some 3px wider on Linux than on a Mac.
 */
async function headerFits(page) {
  const past = await page.evaluate((spare) => {
    const width = document.documentElement.clientWidth
    const names = [...document.querySelectorAll('body > div header :is(a, button)')]
      .filter(control => control.checkVisibility() && control.getBoundingClientRect().right > width - spare)
      .map(control => control.getAttribute('aria-label') ?? control.textContent.trim())
    return document.documentElement.scrollWidth > width ? [...names, 'the page itself'] : names
  }, 4)
  if (past.length) throw new Error(`wider than the screen: ${past.join(', ')}`)
}

/** The controls to try, each on a page of its own, on the screen it is for. */
const CONTROLS = [
  { name: 'the menus of the header, drawn ahead', use: menusDrawnAhead, screen: { viewport: { width: 1280, height: 800 } } },
  { name: 'a tab of the first screen picked before the page is alive', use: tabPickedEarly, screen: { viewport: { width: 1280, height: 800 } } },
  { name: 'the contents drawer on a phone', use: contentsDrawer, screen: { viewport: { width: 390, height: 844 }, hasTouch: true } },
  { name: 'the header on the narrowest phone', use: headerFits, screen: { viewport: { width: 320, height: 640 }, hasTouch: true } },
  { name: 'typing into the search as it opens', use: searchTyping, screen: { viewport: { width: 1280, height: 800 } } },
]

/** Tries one control, and returns what failed. */
function tryControl(browser, origin, { name, use, screen }, { live }) {
  return withPage(browser, origin, { live, ...screen }, async (page) => {
    await page.goto(`${origin}${CONTROLS_PAGE}`, { waitUntil: 'load' })
    await settled(page)
    try {
      await use(page)
      return []
    }
    catch (error) {
      return [`${CONTROLS_PAGE}: ${name} (${error.message.split('\n')[0]})`]
    }
  })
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
      for (const control of CONTROLS) failures.push(...await tryControl(browser, origin, control, { live }))
      return failures
    }
    const failures = values.origin ? await check(new URL(values.origin).origin, true) : await serveBuild(origin => check(origin, false))
    if (failures.length) {
      console.error(`${site} in ${name}: ${failures.length} failed\n${failures.map(line => `  ✗ ${line}`).join('\n')}`)
      process.exitCode = 1
      return
    }
    console.log(`${site} in ${name}: the homepage, the docs and the playground start, their links open in the app, the contents drawer, the search, the header's menus and the first screen's tabs answer, the header fits the narrowest phone, and the policy blocks no script and no icon.`)
  }
  finally {
    await browser.close()
  }
}

if (import.meta.main) await main()
