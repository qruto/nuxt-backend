import { fileURLToPath } from 'node:url'
import type { Resolver } from '@nuxt/kit'
import type { Nuxt } from '@nuxt/schema'
import { describe, expect, it, vi } from 'vitest'
import { registerBaseComponentAliases, registerSaasComposables } from '../../src/nuxt/registry'

// What the module registers by name, call by call and in order: every
// composable, component and Nitro import src/nuxt/registry/ composes from
// its capability files. The order is the one the generated reference and the
// agent skills list them in, so a split or a move that keeps the names but
// not the order fails here, against the snapshot beside this file.

const calls = vi.hoisted(() => [] as Array<Record<string, unknown>>)

vi.mock('@nuxt/kit', async (importOriginal) => {
  const kit = await importOriginal<typeof import('@nuxt/kit')>()
  const record = (kind: string) => (...args: unknown[]) => {
    calls.push({ [kind]: args.length === 1 ? args[0] : args })
    return { dst: `<buildDir>/${(args[0] as { filename?: string }).filename ?? ''}` }
  }
  return { ...kit, addComponent: record('addComponent'), addImports: record('addImports'), addServerImports: record('addServerImports'), addTemplate: record('addTemplate') }
})

const root = fileURLToPath(new URL('../../', import.meta.url)).replaceAll('\\', '/')
const resolver = { resolve: (path: string) => `<src>/${path.replace(/^\.\//, '')}` } as Resolver
const nuxt = (dev: boolean) => ({ options: { dev } }) as Nuxt

/** The calls one registration makes, with every absolute path relative to the repository. */
function registered(register: () => void): string {
  calls.length = 0
  register()
  return `${JSON.stringify(calls, (_key, value: unknown) => typeof value === 'string' ? value.replaceAll('\\', '/').replaceAll(root, '<root>/') : value, 2)}\n`
}

describe('the registry, composed', () => {
  it('registers what it always has, in the same order', async () => {
    const snapshot = {
      betterAuth: registered(() => registerSaasComposables(resolver)),
      convexAuth: registered(() => registerSaasComposables(resolver, { betterAuth: false })),
      dev: registered(() => registerBaseComponentAliases(resolver, nuxt(true))),
      production: registered(() => registerBaseComponentAliases(resolver, nuxt(false))),
    }
    for (const [mode, calls] of Object.entries(snapshot)) await expect(calls).toMatchFileSnapshot(`./__snapshots__/nuxt-registry/${mode}.json`)
  })
})
