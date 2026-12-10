import type { Nuxt } from '@nuxt/schema'
import { configFileLocation, configPartsOf, syncConfigFile } from '../config-file'
import { usesScaffoldedLayout } from '../layout'
import type { PathsSource } from '../paths-file'
import { registerAppConfigFiles, syncOnConfigChange } from './brand'
import { logger } from './logger'
import { registerPathsFile } from './paths'

/**
 * The paths the backend links to, and the brand and the labels its emails
 * and notifications read, carried from nuxt.config and app.config into the
 * functions directory: one file, or the three an app laid out as 0.6
 * scaffolded them.
 */
export function registerBackendConfig(options: PathsSource, nuxt: Nuxt): void {
  if (!usesScaffoldedLayout(nuxt.options.rootDir)) return registerConfigFile(options, nuxt)
  registerPathsFile(options, nuxt)
  registerAppConfigFiles(nuxt)
}

/**
 * Keep `config.generated.ts` in step with the two configs: the paths of
 * nuxt.config's `backend` key, and the brand and labels of app.config. It is
 * the one file of the functions directory the module writes: the managed
 * ones are the CLI's (src/managed-files.ts).
 */
export function registerConfigFile(options: PathsSource, nuxt: Nuxt): void {
  const rootDir = nuxt.options.rootDir
  syncOnConfigChange(nuxt, async () => {
    const parts = await configPartsOf(nuxt.options as never, options)
    if (parts && syncConfigFile(rootDir, parts) === 'written') {
      logger.info(`Wrote ${configFileLocation(rootDir).name}: the backend's paths follow nuxt.config, its brand and labels app.config.`)
    }
  })
}
