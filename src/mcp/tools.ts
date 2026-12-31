/**
 * The developer MCP server's tools, as one shape: a name, what it answers,
 * the JSON Schema of its input, whether it only reads, and how it runs.
 * `./project.ts` (the reads), `./writes.ts` and `./docs.ts` build their
 * tools in this shape, and `./server.ts` serves them: one list and one call
 * handler. A write runs only when its call says `dry_run: false` and
 * `confirm: true` ({@link writes}).
 */
import { z } from 'zod'
import { targetRefusal } from '../env-push'

/** A JSON Schema for a tool's input: always an object. */
export interface InputSchema {
  type: 'object'
  properties?: Record<string, unknown>
  required?: string[]
  [key: string]: unknown
}

/** What every tool gets: the project and the mode. */
export interface ToolContext {
  /** The project directory the server runs in. */
  rootDir: string
  /** `--prod`: read production, and list no tool that writes. */
  prod: boolean
}

/** A tool's answer as MCP content, for the docs tool, which answers in the docs MCP's own words. */
export interface ToolContent {
  content: Array<{ type: 'text', text: string }>
  isError?: boolean
}

export interface DevTool {
  name: string
  title: string
  description: string
  inputSchema: InputSchema
  /** False for a tool that may change something: it writes only when asked to ({@link writes}), and `--prod` never lists it. */
  readOnly: boolean
  /** True for a tool that writes nothing itself but runs the project's own code, its tests, which may: a client is told it is not read-only. */
  runsCode: boolean
  /** True for a tool that reaches beyond the project: a provider's account, or the docs. */
  provider: boolean
  run: (args: Record<string, unknown>, context: ToolContext) => Promise<unknown>
}

/**
 * Why a tool answered with no data: not signed in, refused. Its
 * message is what the agent reads, and says what to do next.
 */
export class ToolRefusal extends Error {
  override name = 'ToolRefusal'
}

/** A tool's answer that is MCP content already, passed on as it is. */
export class PassThrough {
  readonly result: ToolContent
  constructor(result: ToolContent) {
    this.result = result
  }
}

/**
 * A tool whose input a zod object describes: the schema it lists is that
 * object's JSON Schema, and a call's arguments are parsed by it, so a wrong
 * argument answers with what was wrong rather than reaching a provider.
 */
export function defineTool<S extends z.ZodObject>(definition: {
  name: string
  title: string
  description: string
  input: S
  readOnly?: boolean
  runsCode?: boolean
  provider?: boolean
  run: (args: z.output<S>, context: ToolContext) => Promise<unknown>
}): DevTool {
  const { $schema: _, ...schema } = z.toJSONSchema(definition.input, { io: 'input' }) as InputSchema & { $schema?: string }
  return {
    name: definition.name,
    title: definition.title,
    description: definition.description,
    inputSchema: schema,
    readOnly: definition.readOnly ?? true,
    runsCode: definition.runsCode ?? false,
    provider: definition.provider ?? false,
    async run(args, context) {
      const parsed = definition.input.safeParse(args)
      if (!parsed.success) throw new ToolRefusal(`Invalid arguments: ${z.prettifyError(parsed.error)}`)
      // A tool that writes writes the dev deployment: a call that is no dry run is held to it.
      if (definition.readOnly === false && parsed.data.dry_run !== true) {
        const refused = await targetRefusal(context.rootDir)
        if (refused) throw new ToolRefusal(`${definition.name} refused, and nothing changed: ${refused} Production is written at a terminal, with --prod --yes.`)
      }
      return definition.run(parsed.data, context)
    },
  }
}

/** The two arguments every write tool takes: it plans, and writes nothing, unless both say otherwise. */
export const writeArgs = {
  dry_run: z.boolean().default(true).describe('Plan the change and make none: true by default. The answer is the same envelope, with the plan as `data`'),
  confirm: z.boolean().default(false).describe('With dry_run: false, make the change. Pass it once the person has seen the dry run and agreed'),
}

/**
 * Whether a write tool's call writes: only with `dry_run: false` and
 * `confirm: true`. `dry_run: false` alone is refused, so an agent that
 * drops the dry run still changes nothing it did not mean to.
 */
export function writes({ dry_run, confirm }: { dry_run: boolean, confirm: boolean }): boolean {
  if (dry_run) return false
  if (!confirm) throw new ToolRefusal('Refused: nothing changed. A write runs with dry_run: false and confirm: true; call it with dry_run: true first, show the person the plan, and confirm once they agree.')
  return true
}

/** The message of anything thrown, without a stack. */
export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
