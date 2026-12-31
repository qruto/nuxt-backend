import { globSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { BACKEND_PAGE_DEFS } from '../../src/pages'

/**
 * Every route Panels serves (templates/panels), as Nuxt names them: its own
 * pages (`strips/[id].vue` is `/strips/:id`), and the packaged pages at
 * their default paths, which it keeps.
 */
export function panelsRoutes(): string[] {
  const own = globSync('**/*.vue', { cwd: fileURLToPath(new URL('../../templates/panels/app/pages', import.meta.url)) })
    .map(file => `/${file.split('\\').join('/').replace(/\.vue$/, '').replace(/(?:^|\/)index$/, '').replace(/\[([^\]]+)\]/g, ':$1')}`)
  return [...new Set([...own, ...BACKEND_PAGE_DEFS.map(def => def.defaultPath)])].sort()
}
