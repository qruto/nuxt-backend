import { describe, expect, it } from 'vitest'
import { cliSchemas, staleSchemas } from '../../scripts/cli-schemas.mjs'
import { COMMAND_CONTRACTS, loadCommandTree, schemaUrl } from '../../src/cli/contract'
import { main } from '../../src/cli/main'

// Each command's `--json` document has a schema, published where its
// `schema` points and made from the types the command returns. The schema
// program reads the whole CLI, hence the timeout.

describe('the schemas of --json', { timeout: 120_000 }, () => {
  const schemas = cliSchemas() as Map<string, string>

  it('are the ones the code makes: run `pnpm cli:schemas`', () => {
    expect(staleSchemas(schemas)).toEqual([])
  })

  it('are one per command, and one for a line that names none', async () => {
    await loadCommandTree(main)
    expect([...schemas.values()].map(text => (JSON.parse(text) as { $id: string }).$id).sort()).toEqual([...COMMAND_CONTRACTS.keys(), 'nuxt-backend'].map(schemaUrl).sort())
  })
})
