/**
 * What the app's `convex.config.ts` mounts, against what its backend needs:
 * the package's own component with every env name it declares forwarded, and
 * the Convex component behind each optional feature a backend file turns on
 * (chats, knowledge stores, room presence). Read from the file's syntax:
 * the `convex-config` doctor check, and the DevTools panel's Overview.
 */
import { join } from 'node:path'
import { backendFileOf, setsOption } from './backend-file'
import { FORWARDED_ENV } from './convex/core/forwarded-env'
import { finding, type PreflightFinding } from './diagnostics/findings'
import { resolveFunctionsDir } from './functions-dir'
import { aiFeatures } from './named-models'
import { keyOf, type Node, parse, readTextIfPresent, walk } from './source-text'

/** One component, by its import source: the name the app mounts it by (the usual one while it is missing), and whether it is mounted. */
export interface ComponentMount {
  from: string
  name: string
  mounted: boolean
}

/** What `convex.config.ts` mounts and forwards. */
export interface ConvexConfig {
  /** The file, relative to the app root. */
  file: string
  /** The components the backend needs, then every other one the app mounts. */
  mounts: ComponentMount[]
  /** What needs each component the file does not mount: `ai.chat`, by its import source. */
  missing: Array<{ from: string, name: string, feature?: string }>
  /**
   * Names the `backend` component declares that the mount does not forward:
   * only for an `env` object written out by name, where one the component
   * gained since is easy to miss. `forwardEnv(app.env)` forwards them all.
   */
  missingForwards: string[]
  /** Why the file could not be read: it is not there, or the parser's message. */
  unreadable?: string
}

/** The package's own component, as `convex.config.ts` imports it. */
const BACKEND_COMPONENT = 'nuxt-backend/convex.config'

/** The components the backend in `rootDir` needs mounted: the package's own, then one for each optional feature its files turn on. */
async function neededMounts(rootDir: string): Promise<ConvexConfig['missing']> {
  const { chat, knowledge } = aiFeatures(rootDir)
  const presence = setsOption(await backendFileOf(rootDir), 'presence')
  return [
    { from: BACKEND_COMPONENT, name: 'backend' },
    ...chat ? [{ from: '@convex-dev/agent/convex.config', name: 'agent', feature: 'ai.chat' }] : [],
    ...knowledge ? [{ from: '@convex-dev/rag/convex.config', name: 'rag', feature: 'ai.knowledge' }] : [],
    ...presence ? [{ from: '@convex-dev/presence/convex.config', name: 'presence', feature: 'the presence key' }] : [],
  ]
}

/** The program's import bindings: local name → source, a `.js` ending dropped. */
function importSources(program: Node): Map<string, string> {
  return new Map((program.body as Node[]).filter(statement => statement.type === 'ImportDeclaration').flatMap(statement =>
    (statement.specifiers as Node[]).map(specifier => [(specifier.local as Node).name as string, ((statement.source as Node).value as string).replace(/\.js$/, '')] as const)))
}

/** Every `<app>.use(<identifier>, …)` call of the program, wherever it is: the source the identifier is imported from, its name, and the call's options. */
function mountCalls(program: Node): Array<{ from: string, name: string, options?: Node }> {
  const sources = importSources(program)
  const calls: Array<{ from: string, name: string, options?: Node }> = []
  walk(program, (node) => {
    const callee = node.callee as Node | undefined
    if (node.type !== 'CallExpression' || callee?.type !== 'MemberExpression' || (callee.property as Node).name !== 'use') return
    const [component, options] = node.arguments as Node[]
    const from = component?.type === 'Identifier' ? sources.get(component.name as string) : undefined
    if (from) calls.push({ from, name: component!.name as string, options })
  })
  return calls
}

/** The names the component declares that its mount leaves out of an `env` object written by name; none for any other `env`. */
function unforwarded(options: Node | undefined): string[] {
  if (options?.type !== 'ObjectExpression') return []
  const env = (options.properties as Node[]).find(property => keyOf(property) === 'env')?.value as Node | undefined
  if (env?.type !== 'ObjectExpression') return []
  const present = new Set((env.properties as Node[]).map(keyOf))
  return FORWARDED_ENV.filter(name => !present.has(name))
}

/** What `unreadable` says of a file that is not there. */
const ABSENT = 'there is no such file'

/** Read the app's `convex.config.ts`. Never throws on what the file holds. */
export async function readConvexConfig(rootDir: string): Promise<ConvexConfig> {
  const dir = resolveFunctionsDir(rootDir)
  const file = `${dir}/convex.config.ts`
  const code = readTextIfPresent(join(rootDir, dir, 'convex.config.ts'))
  const program = code === undefined ? ABSENT : parse(await import('magicast'), code)
  if (typeof program === 'string') return { file, mounts: [], missing: [], missingForwards: [], unreadable: program }
  const calls = mountCalls(program)
  const needed = await neededMounts(rootDir)
  const callOf = (from: string) => calls.find(call => call.from === from)
  return {
    file,
    mounts: [
      ...needed.map(({ from, name }) => ({ from, name: callOf(from)?.name ?? name, mounted: Boolean(callOf(from)) })),
      ...calls.filter(call => !needed.some(({ from }) => from === call.from)).map(({ from, name }) => ({ from, name, mounted: true })),
    ],
    missing: needed.filter(({ from }) => !callOf(from)),
    missingForwards: unforwarded(callOf(BACKEND_COMPONENT)?.options),
  }
}

/** The `convex-config` finding for the app in `rootDir`. */
export async function convexConfigFinding(rootDir: string): Promise<PreflightFinding> {
  const { file, missing, missingForwards, unreadable } = await readConvexConfig(rootDir)
  if (unreadable !== undefined) {
    return finding('convex-config', 'warn', `Could not check the mounts: ${file}: ${unreadable}.`, unreadable === ABSENT ? 'Run `npx nuxt-backend doctor --fix`, which writes it.' : 'Fix the syntax error, then run doctor again.')
  }
  if (missing.length > 0) {
    return finding(
      'convex-config',
      'fail',
      `${file} does not mount ${missing.map(({ name, feature }) => feature ? `${name}, which ${feature} runs on` : `${name}, the package's own component`).join('; ')}.`,
      missing.map(({ from, name, feature }) => feature
        ? `\`pnpm add ${from.replace('/convex.config', '')}\`, then \`import ${name} from '${from}'\` and \`app.use(${name})\` in ${file}`
        : `\`import ${name} from '${from}'\` and \`app.use(${name}, { env: forwardEnv(app.env) })\` in ${file}, with \`env\` and \`forwardEnv\` from 'nuxt-backend/app'`).join('; '),
    )
  }
  if (missingForwards.length > 0) {
    return finding(
      'convex-config',
      'warn',
      `${file} does not forward ${missingForwards.join(', ')} to the backend component: the features that read them stay off.`,
      `Write \`app.use(backend, { env: forwardEnv(app.env) })\`, with \`forwardEnv\` from 'nuxt-backend/app': it forwards every name.`,
    )
  }
  return finding('convex-config', 'pass', `${file} mounts every component the backend needs.`)
}
