import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { loadCatalog } from '../../src/cli/billing/doctor'

// The MCP server and the dev server run the billing checks for as long as
// they are open, and Node keeps every module it loaded: an edited catalog
// has to be read again.

let rootDir: string
beforeEach(() => {
  rootDir = mkdtempSync(join(tmpdir(), 'billing-catalog-'))
  mkdirSync(join(rootDir, 'backend'))
  writeFileSync(join(rootDir, 'convex.json'), JSON.stringify({ functions: 'backend/' }))
})
afterEach(() => rmSync(rootDir, { recursive: true, force: true }))

it('reads the catalog as it is now, though this process loaded it before an edit', async () => {
  const write = (amount: number) => writeFileSync(join(rootDir, 'backend/billing.catalog.ts'), `export default { plans: { pro: { name: 'Pro', prices: { month: ${amount} } } } }\n`)
  write(1000)
  const before = await loadCatalog(rootDir)
  expect(before!.catalog.plans!.pro!.prices).toEqual({ month: 1000 })
  // Unchanged, the module already loaded serves again.
  expect((await loadCatalog(rootDir))!.catalog).toBe(before!.catalog)
  write(29_000)
  expect((await loadCatalog(rootDir))!.catalog.plans!.pro!.prices).toEqual({ month: 29_000 })
})
