import { stat } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'

/**
 * Import a module of the app as it is now. Node keeps every module URL it has
 * loaded for the life of the process, which for the dev server and the MCP
 * server is hours, so the URL is keyed on the file's modification time and
 * size: an edit loads afresh, and a file nobody touched reuses the module
 * already loaded instead of adding another.
 */
export async function importFresh<T>(path: string): Promise<T> {
  const { mtimeMs, size } = await stat(path)
  return await import(`${pathToFileURL(path).href}?v=${mtimeMs}-${size}`) as T
}
