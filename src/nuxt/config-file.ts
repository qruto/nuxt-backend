import type { Nuxt } from '@nuxt/schema'
import { configFileLocation, configPartsOf, syncConfigFile } from '../config-file'
import type { PathsSource } from '../paths-file'
import { syncOnConfigChange } from './brand'
import { logger } from './logger'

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
