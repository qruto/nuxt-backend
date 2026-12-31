import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { BACKEND_ENV, CONTRACT_ENV_NAMES } from '../../src/convex/core/env-registry'
import { applyProductionPosture, deploymentEnvId, finding, FINDINGS, type FindingId } from '../../src/diagnostics/findings'
import { schemaUrl } from '../../src/cli/contract'
import { CAPABILITY_NAMES } from '../../src/convex/core/capabilities'
import { doctorEnvelope } from '../../src/diagnostics/engine'
import { RENAMES } from '../../src/guidance/renames'
import before from '../fixtures/upgrade/0.7.2/surface.json'
import { schemaErrors } from '../helpers/json-schema'

// The findings registry against everything that names a finding: the checks
// that emit them, the env registry, the production posture, the docs pages,
// the ids the last release published and the JSON Schema. The Diagnostics
// page is generated from it (test/docs/docs-lookups.test.ts).

const root = fileURLToPath(new URL('../..', import.meta.url))
const read = (path: string) => readFileSync(join(root, path), 'utf8')
const ids = Object.keys(FINDINGS) as FindingId[]

function walk(dir: string): string[] {
  return readdirSync(join(root, dir)).flatMap((entry) => {
    const path = `${dir}/${entry}`
    if (statSync(join(root, path)).isDirectory()) return walk(path)
    return /\.(?:ts|vue)$/.test(entry) && !entry.endsWith('.test.ts') ? [path] : []
  })
}

/** The checks' sources: everything that can emit a finding, the registry itself left out. */
const checks = walk('src').filter(path => !path.startsWith('src/diagnostics/findings/') && path !== 'src/convex/core/env-registry.ts').map(read).join('\n')

/** The backticked names between two markers of a page. */
function namesBetween(text: string, from: string, to: string): Set<string> {
  const start = text.indexOf(from)
  const section = text.slice(start, text.indexOf(to, start + from.length))
  return new Set([...section.matchAll(/`([a-z0-9]+(?:-[a-z0-9]+)*)`/g)].map(match => match[1]!))
}

describe('the findings registry', () => {
  it('gives every finding a kebab-case id and a known capability', () => {
    expect(ids.length).toBeGreaterThan(30)
    for (const id of ids) {
      expect(id).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
      expect(CAPABILITY_NAMES).toContain(FINDINGS[id].capability)
    }
  })

  it.each(ids)('%s is emitted by a check', (id) => {
    const fromEnv = CONTRACT_ENV_NAMES.some(name => deploymentEnvId(name) === id)
    expect(fromEnv || checks.includes(`'${id}'`), `no check emits ${id}: drop it from the registry`).toBe(true)
  })

  it('reports each name of the deployment\'s contract with a finding of its own, but the three no finding checks yet', () => {
    // The marketing sender and the sending region list none: arriving with the checks that read them.
    expect(CONTRACT_ENV_NAMES.filter(name => BACKEND_ENV[name].findings.length === 0)).toEqual(['EMAIL_MARKETING_FROM', 'EMAIL_REGION', 'BILLING_PROVIDER'])
    // The four of the storage bucket are one finding's: they work together or not at all.
    expect(CONTRACT_ENV_NAMES.filter(name => (BACKEND_ENV[name].findings as readonly string[]).includes('storage-bucket'))).toEqual(['STORAGE_ENDPOINT', 'STORAGE_BUCKET', 'STORAGE_ACCESS_KEY_ID', 'STORAGE_SECRET_ACCESS_KEY'])
    for (const name of CONTRACT_ENV_NAMES.filter(name => BACKEND_ENV[name].findings.length > 0 && !name.startsWith('STORAGE_'))) {
      expect(FINDINGS[deploymentEnvId(name)]?.title, name).toBe(`Deployment ${name}`)
      expect(BACKEND_ENV[name].findings, name).toContain(deploymentEnvId(name))
    }
  })

  it('links env names only to registered findings', () => {
    for (const [name, entry] of Object.entries(BACKEND_ENV)) {
      for (const id of entry.findings) expect(ids, `${name} → ${id}`).toContain(id)
    }
  })

  it('builds a reported finding from the registry', () => {
    expect(finding('billing-portal', 'warn', 'Plan changes are off.', 'Turn them on.')).toEqual({
      id: 'billing-portal',
      capability: 'billing',
      title: 'Customer portal',
      status: 'warn',
      message: 'Plan changes are off.',
      fixHint: 'Turn them on.',
      docsUrl: 'https://nuxt-backend.dev/d/billing-portal',
    })
  })

  it('fails under --prod only the warns of findings marked for it', () => {
    const reported = [
      finding('email-transport', 'warn', 'No key.'),
      finding('email-transport', 'pass', 'Key set.'),
      finding('deployment-email-from', 'warn', 'No sender.'),
    ]
    expect(applyProductionPosture(reported).map(item => item.status)).toEqual(['fail', 'pass', 'warn'])
  })
})

describe('the findings in the docs', () => {
  it('escalates under --prod exactly what the production page lists', () => {
    const listed = namesBetween(read('website/content/docs/06.ship/index.md'), 'These findings escalate', 'Everything else')
    expect([...listed].filter(name => (ids as string[]).includes(name)).sort()).toEqual(ids.filter(id => FINDINGS[id].prod === 'fail').sort())
  })

  // Every id's Diagnostics entry, where /d/<id> lands, is generated from
  // this registry: test/docs/docs-lookups.test.ts holds the page to it.

  // STABILITY.md promises the ids: the surface 0.7.2 published is the frozen
  // list, and its diff with the registry is what a release renamed or dropped.
  it('keeps every id 0.7.2 published, in its capability, or says in the rename map where it went', () => {
    const published: Record<string, string> = before.findings
    const kept = Object.keys(published).filter(id => id in FINDINGS)
    expect(kept.length).toBeGreaterThan(30)
    expect(kept.filter(id => FINDINGS[id as FindingId].capability !== published[id])).toEqual([])
    const renamed = new Set(RENAMES.map(entry => entry.from))
    expect(Object.keys(published).filter(id => !kept.includes(id) && !renamed.has(id))).toEqual([])
  })

  it('never drops a capability 0.7.2 published', () => {
    expect(CAPABILITY_NAMES).toEqual(expect.arrayContaining(Object.keys(before.capabilities)))
  })
})

describe('the JSON Schema', () => {
  const schema = JSON.parse(read('website/public/schemas/doctor.json')) as {
    $id: string
    required: string[]
    properties: Record<string, unknown>
    $defs: Record<'DoctorData' | 'ReportedCapability' | 'EnvelopeError', { required: string[], properties: Record<string, unknown> }> & { Finding: { required: string[], properties: { capability: { enum: string[] }, status: { enum: string[] } } } }
  }
  const item = schema.$defs.Finding

  it('is published where the report says', () => {
    expect(schema.$id).toBe(schemaUrl('doctor'))
  })

  it('describes an envelope exactly', () => {
    const failing = finding('auth-secret', 'fail', 'Too short.', 'Set it again.')
    const capability = { name: 'auth' as const, title: 'Auth', state: 'failing' as const, reason: 'a check fails', providers: [], missingEnv: [], findings: { pass: 0, warn: 0, fail: 1 }, top: failing, docsUrl: 'https://nuxt-backend.dev/docs', devtools: 'overview' as const }
    const report = doctorEnvelope({
      findings: [failing],
      report: { deployment: { kind: 'cloud-dev' }, status: 'failing', capabilities: [capability], summary: '0 live' },
      project: { package: '^0.7.0', installed: '0.7.0', backend: null }, unread: [],
    }, { prod: false, dryRun: false, repairs: [] })
    expect(Object.keys(report).sort()).toEqual(Object.keys(schema.properties).sort())
    expect([...schema.required].sort()).toEqual(Object.keys(report).sort())
    expect(Object.keys(report.data).sort()).toEqual(Object.keys(schema.$defs.DoctorData.properties).sort())
    expect(Object.keys(report.data.capabilities[0]!).sort()).toEqual([...schema.$defs.ReportedCapability.required].sort())
    expect(Object.keys(report.errors[0]!).sort()).toEqual([...schema.$defs.EnvelopeError.required].sort())
    expect(Object.keys(report.data.findings[0]!).sort()).toEqual([...item.required].sort())
    expect(Object.keys(item.properties).sort()).toEqual([...item.required].sort())
    expect(report).toMatchObject({ ok: false, command: 'doctor', errors: [{ code: 'auth-secret', fix: 'Set it again.', docs: 'https://nuxt-backend.dev/d/auth-secret' }] })
  })

  it('admits a run with no deployment configured, and a failed repair', () => {
    const pending = finding('convex-codegen', 'warn', 'No codegen yet.', 'Run: npx convex dev')
    const report = doctorEnvelope({
      findings: [pending],
      report: { deployment: { kind: 'none' }, status: 'degraded', capabilities: [], summary: '0 live' },
      project: { package: '^0.7.0', installed: '0.7.0', backend: null }, unread: [],
    }, { prod: false, dryRun: false, repairs: ['project files', 'email sync'], failedRepairs: ['email sync'] })
    expect(schemaErrors(schema as unknown as Record<string, unknown>, JSON.parse(JSON.stringify(report)))).toEqual([])
    expect(report).toMatchObject({ ok: false, deployment: { kind: 'none' }, errors: [{ code: 'repair-failed' }] })
  })

  it('names --fix next only for a finding it repairs, and the push for the function contract', () => {
    const envelope = (...findings: ReturnType<typeof finding>[]) => doctorEnvelope({
      findings,
      report: { deployment: { kind: 'cloud-dev' }, status: 'failing', capabilities: [], summary: '' },
      project: { package: '^0.7.0', installed: '0.7.0', backend: null }, unread: [],
    }, { prod: false, dryRun: false })
    const contract = finding('function-contract', 'fail', 'Deployed functions missing: backend:getPricing.')
    expect(envelope(contract).next).toEqual(['npx nuxt-backend dev'])
    expect(envelope(contract, finding('auth-secret', 'fail', 'Too short.')).next).toEqual(['npx nuxt-backend doctor --fix', 'npx nuxt-backend dev'])
    expect(envelope(finding('convex-codegen', 'fail', 'No codegen.')).next).toEqual([])
  })

  it('names the capabilities and statuses the code has', () => {
    expect(item.properties.capability.enum).toEqual([...CAPABILITY_NAMES].sort())
    expect(item.properties.status.enum).toEqual(['fail', 'pass', 'warn'])
  })
})

describe('the sources', () => {
  it('build no finding by hand: every one goes through finding()', () => {
    // A literal `{ id: …, title: … }` would skip the registry's capability and docs link.
    const literal = walk('src').filter(path => !path.startsWith('src/diagnostics/findings/')).filter(path => /\{\s*id: '[a-z-]+',\s*title:/.test(read(path)))
    expect(literal.map(path => relative(root, join(root, path)).split(sep).join('/'))).toEqual([])
  })
})
