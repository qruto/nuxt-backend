import { resolve } from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { importsReached } from '../helpers/action-only-imports'

// Convex runs `import()` in actions only. A query or a mutation that reaches
// one fails on every deployment, and passes under convex-test, which runs in
// Node. An optional peer is loaded with `import()`, so this holds each such
// load to the actions. What runs on a deployment: scripts/check-convex-runtime.mjs.

const ROOT = resolve(import.meta.dirname, '../..')

/**
 * What a mutation's path names and only an action runs: `prepare` checks a
 * prompt with the safety classifier when it is given `moderate`, which
 * `prepareCall` alone passes, in the metered actions. The classifier's own
 * `ctx` type asks for an action's (`ModerationCtx`). `email`
 * is the domain `setupEmail` builds once, as the app's file loads: a
 * handler that names it runs none of the building, and a function it calls
 * on it is still followed.
 */
const ACTION_ONLY = new Set(['prepare > moderation', 'prepare > requireSafe', 'email > setupEmail'])

/** Loaded by `nuxt-backend/test` alone, in Node: no deployment holds them. */
const TEST_ONLY = new Set(['test.ts', 'ai/test-models.ts'].map(file => resolve(ROOT, 'src/convex', file)))

/** The program of one file, with no library: the graph reads names, not types. */
function sample(text: string) {
  const name = '/app/src/convex/sample.ts'
  const source = ts.createSourceFile(name, text, ts.ScriptTarget.ESNext, true)
  const host: ts.CompilerHost = { ...ts.createCompilerHost({}), getSourceFile: file => file === name ? source : undefined, writeFile: () => {} }
  const program = ts.createProgram([name], { noLib: true, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ESNext }, host)
  return importsReached(program, [program.getSourceFile(name)!]).map(({ module, path }) => [module, ...path])
}

const DECLARED = 'declare const query: any, mutation: any, action: any\n'

describe('import() in a query or a mutation', () => {
  it('is found where the handler makes it, and through the functions it calls', () => {
    expect(sample(`${DECLARED}
      const load = async () => (await import('peer')).Client
      function client() { return load() }
      export const list = query({ handler: async () => import('inline') })
      export const send = mutation({ handler: async () => client() })
    `)).toEqual([
      ['inline', 'sample.ts: list'],
      ['peer', 'sample.ts: send', 'client', 'load'],
    ])
  })

  it('is found through a factory\'s result, a destructured method and an interface', () => {
    expect(sample(`${DECLARED}
      interface Rails { charge: () => unknown }
      const rails = (): Rails => ({ charge: async () => import('peer') })
      const build = () => { const prepare = () => { const { charge } = rails(); return charge() }; return { prepare } }
      const { prepare } = build()
      export const send = mutation({ handler: async () => prepare() })
    `)).toContainEqual(['peer', 'sample.ts: send', 'prepare', 'charge'])
  })

  it('is left alone in an action, and in an action a factory defines beside a mutation', () => {
    expect(sample(`${DECLARED}
      const load = () => import('peer')
      export const run = action({ handler: async () => load() })
      const chat = () => { const reply = action({ handler: async () => load() }); const name = () => 'chat'; return { name, reply } }
      export const send = mutation({ handler: async () => chat().name() })
    `)).toEqual([])
  })

  it('is in none of the package\'s', { timeout: 180_000 }, () => {
    const onUnRecoverableConfigFileDiagnostic = (diagnostic: ts.Diagnostic) => {
      throw new Error(ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'))
    }
    const config = ts.getParsedCommandLineOfConfigFile(resolve(ROOT, 'tsconfig.convex.json'), { noEmit: true }, { ...ts.sys, onUnRecoverableConfigFileDiagnostic })!
    const program = ts.createProgram(config.fileNames, config.options)
    const own = new Set(config.fileNames.map(file => resolve(file)).filter(file => !TEST_ONLY.has(file)))
    const files = program.getSourceFiles().filter(file => own.has(resolve(file.fileName)))
    expect(files.length).toBeGreaterThan(300)
    expect(importsReached(program, files, ACTION_ONLY).map(({ module, path }) => `${path.join(' > ')} imports ${module}`)).toEqual([])
  })
})
