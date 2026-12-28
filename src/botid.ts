import { createRequire } from 'node:module'
import { join } from 'node:path'

/** Whether `botid` resolves from the app's root, as its build would find it. */
export function botIdInstalled(rootDir: string): boolean {
  try {
    createRequire(join(rootDir, 'package.json')).resolve('botid')
    return true
  }
  catch {
    return false
  }
}
