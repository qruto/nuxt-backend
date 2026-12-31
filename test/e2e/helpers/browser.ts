import * as playwright from 'playwright-core'
import type { Browser } from 'playwright-core'

/** The engines the e2e project runs in: Chrome and Edge, Firefox, and the one Safari and every browser on an iPhone are built on. */
export const ENGINES = ['chromium', 'firefox', 'webkit'] as const
export type Engine = typeof ENGINES[number]

/**
 * The engine this run drives: `E2E_BROWSER`, or Chromium. CI runs the suite
 * once in each; a machine needs that engine first, from
 * `pnpm exec playwright-core install <engine>`.
 */
export const engine: Engine = ENGINES.find(name => name === process.env.E2E_BROWSER) ?? 'chromium'
if (process.env.E2E_BROWSER && process.env.E2E_BROWSER !== engine) {
  throw new Error(`E2E_BROWSER is "${process.env.E2E_BROWSER}": it takes ${ENGINES.join(', ')}.`)
}

/** The same choice for `setup()` of `@nuxt/test-utils/e2e`. */
export const browserOptions = { type: engine }

/** Starts the engine, for a test that serves its own page. */
export const launchBrowser = (): Promise<Browser> => playwright[engine].launch()
