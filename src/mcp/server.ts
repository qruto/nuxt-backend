/**
 * The developer MCP server (`npx nuxt-backend mcp`): one stdio server for
 * the coding agent that builds the app. A few tools over the diagnostics
 * engine, the provider interface and the commands, each answering its
 * command's `--json` envelope: what state the project is in, what an
 * upgrade would do, what billing differs, the dev inbox, and the docs. It
 * runs on the developer's machine and acts on the deployment the project
 * points at. A tool that writes plans by default, and writes only when its
 * call says `dry_run: false` and `confirm: true`; `--prod` lists none.
 *
 * The MCP SDK's `McpServer` serves it, with the tool handlers set on its
 * low-level server, since each tool declares its input with zod
 * (`./tools.ts`) and lists that schema as it is.
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { CallToolRequestSchema, ListToolsRequestSchema, type CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { installedVersion } from '../agents'
import { packageVersion } from '../dirs'
import { docsTools, type DocsClient, docsClient } from './docs'
import { projectTools } from './project'
import { type DevTool, messageOf, PassThrough, ToolRefusal, type ToolContext } from './tools'
import { writeTools } from './writes'

/** The server's name, in its `serverInfo` and in the `.mcp.json` entry `init` writes. */
export const DEVELOPER_MCP_NAME = 'nuxt-backend'

/** What the server tells an agent at `initialize`. */
export function developerMcpInstructions(prod: boolean): string {
  return [
    `The developer MCP server of a nuxt-backend app${prod ? ', reading production: no tool that writes is listed' : ', on its dev deployment and the providers\' test modes'}.`,
    'Each tool answers its command\'s --json envelope: `{ schema, ok, command, version, dryRun, deployment, data, errors, next }`.',
    'Read: `check` (types, tests and setup in one run: call it before saying that a change works), `doctor` (findings and each capability\'s state), `capabilities` (the states alone), `upgrade_plan` (what `upgrade` would do), `billing_check` (the provider against the catalog), `inbox` (the dev deployment\'s sign-in codes) and `docs` (search with `query`, read with `path`).',
    ...prod ? [] : ['Write: `fix` (`doctor --fix`), `upgrade` and `env_push`. Each plans by default; call it with dry_run: false and confirm: true only once the person has seen the plan and agreed.'],
  ].join('\n')
}

export interface DeveloperMcpOptions {
  rootDir: string
  prod: boolean
  /** Tests pass a fake for the docs MCP, the one part that reaches out on its own. */
  docs?: DocsClient
}

/** A tool's answer as an MCP result: data as JSON text, a refusal as an error. */
function resultOf(value: unknown): CallToolResult {
  if (value instanceof PassThrough) return value.result as CallToolResult
  return { content: [{ type: 'text', text: JSON.stringify(value ?? null, null, 2) }] }
}

const refused = (message: string): CallToolResult => ({ content: [{ type: 'text', text: message }], isError: true })

/**
 * Whether a tool acts on what this version of the package holds: its
 * templates, its migrations, its env names. After an update a server still
 * running the old version would plan the old upgrade, and write the old
 * files back.
 */
const actsAsVersion = (tool: DevTool): boolean => !tool.readOnly || tool.name === 'upgrade_plan'

/** The server, its tools wired, not yet connected to a transport. */
export function createDeveloperMcpServer({ rootDir, prod, docs = docsClient() }: DeveloperMcpOptions): { server: McpServer, close: () => Promise<void> } {
  const mcp = new McpServer(
    { name: DEVELOPER_MCP_NAME, title: 'nuxt-backend', version: packageVersion() },
    { capabilities: { tools: {} }, instructions: developerMcpInstructions(prod) },
  )
  const server = mcp.server
  const tools = [...projectTools(), ...docsTools(docs), ...writeTools()]
  /** Every tool this mode lists: with `--prod`, the ones that only read. */
  const listed = tools.filter(tool => !prod || tool.readOnly)
  const context: ToolContext = { rootDir, prod }
  const started = installedVersion(rootDir)

  /** What to say once the app has another version installed than when this server started; null while it has not. */
  const outdated = (): string | null => {
    const installed = installedVersion(rootDir)
    return installed === started ? null : `nuxt-backend ${installed} is installed now, and this MCP server still runs ${packageVersion()}. Restart the server.`
  }

  const answer = async (tool: DevTool, args: Record<string, unknown>): Promise<CallToolResult> => {
    try {
      return resultOf(await tool.run(args, context))
    }
    catch (error) {
      return refused(error instanceof ToolRefusal ? error.message : `${tool.name} failed: ${messageOf(error)}`)
    }
  }

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: listed.map(tool => ({
      name: tool.name,
      title: tool.title,
      description: tool.description,
      inputSchema: tool.inputSchema,
      annotations: { title: tool.title, readOnlyHint: tool.readOnly && !tool.runsCode, destructiveHint: !tool.readOnly, openWorldHint: tool.provider },
    })),
  }))

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const tool = listed.find(candidate => candidate.name === request.params.name)
    if (!tool) {
      const writes = prod && tools.some(candidate => candidate.name === request.params.name)
      return refused(writes ? `Refused: ${request.params.name} changes something, and \`nuxt-backend mcp --prod\` changes nothing. Run its command at a terminal with --prod --yes.` : `No tool named ${request.params.name}.`)
    }
    const note = outdated()
    if (note && actsAsVersion(tool)) return refused(`${tool.name} refused, and nothing changed: ${note} Then call ${tool.name} again, or run its command with \`npx nuxt-backend\`.`)
    const result = await answer(tool, request.params.arguments ?? {})
    return note ? { ...result, content: [...result.content, { type: 'text', text: note }] } : result
  })

  return { server: mcp, close: () => mcp.close() }
}

/**
 * Serve the developer MCP server on stdin and stdout until the client
 * closes it. Stdout carries the protocol and nothing else: every log line
 * the tools' shared code prints goes to stderr.
 */
export async function runDeveloperMcp(options: { rootDir: string, prod: boolean }): Promise<void> {
  const toStderr = (...args: unknown[]) => console.error(...args)
  console.log = toStderr
  console.info = toStderr
  console.debug = toStderr
  console.warn = toStderr
  const { server, close } = createDeveloperMcpServer(options)
  const transport = new StdioServerTransport()
  const closed = new Promise<void>((resolve) => {
    server.server.onclose = resolve
    process.stdin.once('end', resolve)
  })
  await server.connect(transport)
  await closed
  await close()
}
