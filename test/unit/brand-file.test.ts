import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import * as magicast from 'magicast'
import { brandOfAppConfig, brandSourceDirs, readAppBrand } from '../../src/brand-file'

// The one brand: app.config's `backend.brand` (name, logo, postal address)
// carried into the functions directory as brand.generated.ts, which the
// scaffold's email.ts passes to setupEmail.

describe('reading the brand from app.config', () => {
  it('reads the literals of defineAppConfig, and leaves an expression out', () => {
    const text = `export default defineAppConfig({
  backend: {
    brand: { name: 'Panels', logo: \`/logo.png\`, address: process.env.ADDRESS },
    labels: {},
  },
})`
    expect(brandOfAppConfig(magicast, text)).toEqual({ name: 'Panels', logo: '/logo.png' })
  })

  it('reads a plain exported object, and nothing from a file that does not parse or sets no brand', () => {
    expect(brandOfAppConfig(magicast, `export default { backend: { brand: { 'address': 'Panels Ltd, 1 Market St' } } }`)).toEqual({ address: 'Panels Ltd, 1 Market St' })
    expect(brandOfAppConfig(magicast, 'export default defineAppConfig({ ui: {} })')).toEqual({})
    expect(brandOfAppConfig(magicast, 'export default {')).toEqual({})
  })

  it('lets the app\'s own field win over a layer\'s, field by field', async () => {
    const root = mkdtempSync(join(tmpdir(), 'brand-layers-'))
    try {
      mkdirSync(join(root, 'app', 'app'), { recursive: true })
      mkdirSync(join(root, 'layer'))
      writeFileSync(join(root, 'app', 'app', 'app.config.ts'), `export default defineAppConfig({ backend: { brand: { name: 'Panels' } } })`)
      writeFileSync(join(root, 'layer', 'app.config.ts'), `export default defineAppConfig({ backend: { brand: { name: 'Layer', address: '1 Layer Way' } } })`)
      const dirs = brandSourceDirs({ rootDir: join(root, 'app'), _layers: [{ cwd: join(root, 'app'), config: { rootDir: join(root, 'app'), srcDir: join(root, 'app', 'app') } }, { cwd: join(root, 'layer'), config: { rootDir: join(root, 'layer') } }] })
      expect(await readAppBrand(dirs)).toEqual({ name: 'Panels', address: '1 Layer Way' })
    }
    finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
