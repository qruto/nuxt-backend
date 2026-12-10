import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { quoted } from '../../src/brand-file'
import { CONFIG_FILE, configFileFinding, DEFAULT_CONFIG_PARTS, renderConfigFile, syncConfigFile } from '../../src/config-file'
import { packageDir } from '../../src/dirs'
import { syncOnConfigChange } from '../../src/nuxt/brand'

// config.generated.ts: how a value is written into it, where it goes and
// when it is rewritten, doctor's check of it, and when the module syncs it.

let root: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'nuxt-backend-config-file-'))
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

/** The parts of an app whose brand name is `name`. */
const named = (name: string) => ({ ...DEFAULT_CONFIG_PARTS, brand: { name } })

describe('quoted', () => {
  it.each([
    'plain',
    'Acme\'s app',
    'a "quoted" name',
    'back\\slash',
    'two\nlines\tand a tab',
    'Ünïcode and emoji 🚀',
    '${not} a template',
  ])('writes %j as a single-quoted literal that reads back as itself', (value) => {
    const literal = quoted(value)
    expect(literal.startsWith('\'') && literal.endsWith('\'')).toBe(true)
    expect(literal.slice(1, -1)).not.toMatch(/(?<!\\)'/)
    expect(new Function(`return ${literal}`)()).toBe(value)
  })
})

describe('syncConfigFile', () => {
  it('writes nothing for an app without a functions directory yet', () => {
    expect(syncConfigFile(root, DEFAULT_CONFIG_PARTS)).toBe('no-functions-dir')
    expect(() => readFileSync(join(root, 'backend', CONFIG_FILE))).toThrow()
  })

  it('writes the file once, then finds it current until the config says something else', () => {
    mkdirSync(join(root, 'backend'))
    expect(syncConfigFile(root, DEFAULT_CONFIG_PARTS)).toBe('written')
    expect(readFileSync(join(root, 'backend', CONFIG_FILE), 'utf-8')).toBe(renderConfigFile(DEFAULT_CONFIG_PARTS))
    expect(syncConfigFile(root, DEFAULT_CONFIG_PARTS)).toBe('unchanged')
    expect(syncConfigFile(root, named('Acme\'s app'))).toBe('written')
    expect(readFileSync(join(root, 'backend', CONFIG_FILE), 'utf-8')).toContain('    name: \'Acme\\\'s app\',')
  })

  it('writes into the functions directory convex.json names', () => {
    writeFileSync(join(root, 'convex.json'), JSON.stringify({ functions: 'convex/' }))
    mkdirSync(join(root, 'convex'))
    expect(syncConfigFile(root, DEFAULT_CONFIG_PARTS)).toBe('written')
    expect(readFileSync(join(root, 'convex', CONFIG_FILE), 'utf-8')).toBe(renderConfigFile(DEFAULT_CONFIG_PARTS))
  })
})

describe('configFileFinding', () => {
  it('says nothing before there is a functions directory, or when the config did not load', () => {
    expect(configFileFinding(root, DEFAULT_CONFIG_PARTS)).toEqual([])
    mkdirSync(join(root, 'backend'))
    expect(configFileFinding(root, null)).toEqual([])
  })

  it('warns that the file is missing, then that it is out of date, and passes once it is current', () => {
    mkdirSync(join(root, 'backend'))
    expect(configFileFinding(root, DEFAULT_CONFIG_PARTS)).toEqual([expect.objectContaining({ id: 'config-file', status: 'warn', message: expect.stringContaining('backend/config.generated.ts is missing') })])
    syncConfigFile(root, DEFAULT_CONFIG_PARTS)
    expect(configFileFinding(root, named('Acme'))).toEqual([expect.objectContaining({ status: 'warn', message: expect.stringContaining('is out of date with nuxt.config and app.config'), fixHint: expect.stringContaining('doctor --fix') })])
    expect(configFileFinding(root, DEFAULT_CONFIG_PARTS)).toEqual([expect.objectContaining({ status: 'pass' })])
  })
})

describe('syncOnConfigChange', () => {
  /** A Nuxt whose hooks are recorded, rooted at `rootDir`. */
  function nuxtAt(rootDir: string, test = false) {
    const hooks = new Map<string, (...args: unknown[]) => unknown>()
    return { hooks, nuxt: { options: { rootDir, test }, hook: (name: string, fn: (...args: unknown[]) => unknown) => void hooks.set(name, fn) } }
  }

  it('syncs once the modules are done, and again when a script changes, but not for a generated file', async () => {
    const { hooks, nuxt } = nuxtAt(root)
    const sync = vi.fn(async () => {})
    syncOnConfigChange(nuxt as never, sync)
    await hooks.get('modules:done')!()
    expect(sync).toHaveBeenCalledTimes(1)
    await hooks.get('builder:watch')!('change', 'app/app.config.ts')
    await hooks.get('builder:watch')!('change', 'backend/config.generated.ts')
    await hooks.get('builder:watch')!('change', 'app/pages/index.vue')
    expect(sync).toHaveBeenCalledTimes(2)
  })

  it('never syncs under a test runner', () => {
    const { hooks, nuxt } = nuxtAt(root, true)
    syncOnConfigChange(nuxt as never, vi.fn())
    expect(hooks.size).toBe(0)
  })

  it('never syncs in the package\'s own root', () => {
    const { hooks, nuxt } = nuxtAt(`${packageDir}/`)
    syncOnConfigChange(nuxt as never, vi.fn())
    expect(hooks.size).toBe(0)
  })
})
