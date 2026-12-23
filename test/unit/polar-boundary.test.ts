import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// Polar runs on the same fetch adapter as the other providers since 0.7:
// no Polar SDK and no Polar component anywhere the package, its templates,
// its examples or its site run code from. Nothing may import them again,
// and no manifest may depend on them.

const ROOT = fileURLToPath(new URL('../../', import.meta.url))
const PACKAGES = ['@polar-sh/sdk', '@convex-dev/polar']
const CODE = /\.(?:ts|mts|cts|js|mjs|cjs|vue)$/
const SKIP = new Set(['node_modules', '.nuxt', '.output', '.data', 'dist', '_generated', '.vitest-cache'])

function files(dir: string, keep: (name: string) => boolean): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (SKIP.has(entry.name)) return []
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return files(path, keep)
    return keep(entry.name) ? [path] : []
  })
}

const roots = ['src', 'templates', 'examples', 'website'].map(dir => join(ROOT, dir))
const importOf = (name: string) => new RegExp(`(?:from\\s+|import\\s*\\(\\s*|require\\s*\\(\\s*)['"]${name.replace('/', '\\/')}(?:/[^'"]*)?['"]`)

describe('the Polar boundary', () => {
  it('no code imports the Polar SDK or the Polar component', () => {
    const offenders = roots.flatMap(root => files(root, name => CODE.test(name)))
      .flatMap(path => PACKAGES.filter(name => importOf(name).test(readFileSync(path, 'utf8'))).map(name => `${relative(ROOT, path)}: ${name}`))
    expect(offenders).toEqual([])
  })

  it('no manifest depends on them', () => {
    const manifests = [join(ROOT, 'package.json'), ...roots.flatMap(root => files(root, name => name === 'package.json'))]
    const offenders = manifests.flatMap((path) => {
      const manifest = JSON.parse(readFileSync(path, 'utf8')) as Record<string, Record<string, string> | undefined>
      return ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']
        .flatMap(field => PACKAGES.filter(name => manifest[field]?.[name] !== undefined).map(name => `${relative(ROOT, path)} ${field}: ${name}`))
    })
    expect(offenders).toEqual([])
  })

  it('catches an import', () => {
    expect(importOf('@polar-sh/sdk').test(`import { Polar } from '@polar-sh/sdk'`)).toBe(true)
    expect(importOf('@polar-sh/sdk').test(`import { productsList } from "@polar-sh/sdk/funcs/productsList.js"`)).toBe(true)
    expect(importOf('@convex-dev/polar').test(`import polar from '@convex-dev/polar/convex.config'`)).toBe(true)
    expect(importOf('@convex-dev/polar').test(`const x = await import('@convex-dev/polar')`)).toBe(true)
    expect(importOf('@convex-dev/polar').test(`// 0.6 mounted @convex-dev/polar`)).toBe(false)
  })
})
