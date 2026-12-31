import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { legalDetailsFindings } from '../../src/diagnostics/checks/legal'

// doctor --prod on who runs the app: the packaged legal pages are filled from
// `backend.legal` of app.config and leave out what it doesn't set. The file is
// read from the source, never run.

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/** The finding of an app with these files and `backend.pages`. */
async function found(files: Record<string, string>, pages: Record<string, string | false> = {}) {
  const rootDir = mkdtempSync(join(tmpdir(), 'legal-doctor-'))
  dirs.push(rootDir)
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(rootDir, path)), { recursive: true })
    writeFileSync(join(rootDir, path), text)
  }
  const config = { rootDir, srcDir: join(rootDir, 'app'), backend: { pages }, _layers: [{ cwd: rootDir, config: { rootDir, srcDir: join(rootDir, 'app') } }, { cwd: join(rootDir, 'layer') }] }
  return legalDetailsFindings(async () => config as never)
}

const appConfig = (legal: string, before = '') => ({ 'app/app.config.ts': `${before}\nexport default defineAppConfig({ backend: { legal: ${legal} } })\n` })
const WHO = `company: 'Panels Studio Ltd', address: '1 Example Street, Dublin', contact: 'privacy@panels.example'`
const POINTS = `contactPoints: { authorities: 'dsa@panels.example', languages: ['en'] }`

describe('the legal details finding', () => {
  it('passes once the pages say who runs the app, a layer\'s app.config included', async () => {
    expect(await found(appConfig(`{ ${WHO}, ${POINTS} }`))).toEqual([expect.objectContaining({ id: 'legal-details', status: 'pass' })])
    expect(await found({ ...appConfig(`{ ${POINTS} }`), 'layer/app.config.ts': `export default { backend: { legal: { ${WHO} } } }` })).toEqual([expect.objectContaining({ status: 'pass' })])
  })

  it('names each detail that is missing or blank', async () => {
    const [none] = await found({})
    expect(none).toMatchObject({ id: 'legal-details', status: 'warn', message: expect.stringContaining('backend.legal.company, backend.legal.address, backend.legal.contact, backend.legal.contactPoints.authorities, backend.legal.contactPoints.languages') })
    const [blank] = await found(appConfig(`{ company: 'Panels Studio Ltd', address: ' ', contact: 'privacy@panels.example', contactPoints: { authorities: 'dsa@panels.example', languages: [] } }`))
    expect(blank!.message).toContain('doesn\'t set: backend.legal.address, backend.legal.contactPoints.languages.')
  })

  it('asks for the contact points only where the report page is on, and says how to turn it off', async () => {
    const [points] = await found(appConfig(`{ ${WHO} }`))
    expect(points!.fixHint).toContain('backend.pages.report: false')
    expect(await found(appConfig(`{ ${WHO} }`), { report: false })).toEqual([expect.objectContaining({ status: 'pass' })])
  })

  it('counts what only running the app could tell as set', async () => {
    const pass = [expect.objectContaining({ status: 'pass' })]
    expect(await found(appConfig('legal', `import { legal } from './legal'`))).toEqual(pass)
    expect(await found(appConfig(`{ ...shared, ${POINTS} }`, `import { shared } from './legal'`))).toEqual(pass)
    expect(await found(appConfig(`{ company: COMPANY, address: \`\${STREET}, Dublin\`, contact: 'privacy@panels.example', ${POINTS} } as const`))).toEqual(pass)
  })

  it('asks nothing for pages that are off or the app\'s own, and says nothing it can\'t read', async () => {
    const off = { privacy: false, terms: false, accessibility: false } as const
    expect(await found({}, off)).toEqual([])
    const own = { 'app/pages/legal/privacy.vue': '<template>ok</template>', 'app/pages/legal/terms/index.vue': '<template>ok</template>' }
    expect(await found(own, { accessibility: false })).toEqual([])
    expect(await found({ 'app/app.config.ts': 'this is not typescript {' })).toEqual([])
    expect(await legalDetailsFindings(async () => null)).toEqual([])
  })
})
