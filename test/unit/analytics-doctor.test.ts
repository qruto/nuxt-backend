import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { activationFindings } from '../../src/cli/analytics/activation'

// doctor's analytics check: the activation kind the funnel counts is recorded.

describe('the analytics-activation finding', () => {
  let root: string

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'nb-activation-'))
    mkdirSync(join(root, 'backend'))
    writeFileSync(join(root, 'convex.json'), JSON.stringify({ functions: 'backend/' }))
  })

  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  const events = (options: string) => writeFileSync(join(root, 'backend/backend.ts'), `export * from 'nuxt-backend/api'\nexport const backend = defineBackend({ events: ${options} })\n`)

  it('says nothing without a named activation, or without backend/backend.ts', () => {
    expect(activationFindings(root)).toEqual([])
    events('{ notifications }')
    expect(activationFindings(root)).toEqual([])
  })

  it('warns when no backend file records the kind defineBackend names', () => {
    events(`{ activation: 'app.strip_published' }`)
    const [found] = activationFindings(root)
    expect(found).toMatchObject({ id: 'analytics-activation', capability: 'analytics', status: 'warn' })
    expect(found!.message).toContain('defineBackend({ events: { activation } })')
    expect(found!.fixHint).toContain('backend.events.recordBackendEvent')
    // A generated file or a test naming it records nothing.
    mkdirSync(join(root, 'backend/_generated'))
    writeFileSync(join(root, 'backend/_generated/api.ts'), `export const kind = 'app.strip_published'\n`)
    writeFileSync(join(root, 'backend/strips.test.ts'), `record({ type: 'app.strip_published' })\n`)
    expect(activationFindings(root)[0]!.status).toBe('warn')
  })

  it('passes once a backend file records it', () => {
    events(`{ activation: 'app.strip_published' }`)
    writeFileSync(join(root, 'backend/strips.ts'), `await backend.events.recordBackendEvent(ctx, { type: 'app.strip_published' })\n`)
    expect(activationFindings(root)).toEqual([expect.objectContaining({ id: 'analytics-activation', status: 'pass' })])
  })
})

describe('the analytics-activation finding, in comments', () => {
  it('reads neither the named kind nor its recording from a comment', () => {
    const root = mkdtempSync(join(tmpdir(), 'nb-activation-'))
    mkdirSync(join(root, 'backend'))
    writeFileSync(join(root, 'convex.json'), JSON.stringify({ functions: 'backend/' }))
    writeFileSync(join(root, 'backend/backend.ts'), `// defineBackend({ events: { activation: 'app.project_published' } })\nexport const backend = defineBackend({ events: { notifications } })\n`)
    expect(activationFindings(root)).toEqual([])
    writeFileSync(join(root, 'backend/backend.ts'), `export const backend = defineBackend({ events: { activation: 'app.strip_published' } })\n`)
    writeFileSync(join(root, 'backend/strips.ts'), `// await backend.events.recordBackendEvent(ctx, { type: 'app.strip_published' })\n`)
    expect(activationFindings(root)[0]!.status).toBe('warn')
    rmSync(root, { recursive: true, force: true })
  })
})
