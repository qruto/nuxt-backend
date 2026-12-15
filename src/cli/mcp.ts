/**
 * `nuxt-backend mcp` — the developer MCP server, on stdin and stdout, for
 * the coding agent that builds the app (src/mcp/server.ts). `init` writes it
 * into `.mcp.json`, so an agent that reads that file starts it on its own.
 */
import { existsSync } from 'node:fs'
import { MCP_SDK } from '../agents'
import { nonProductionDeployKey } from '../env-push'
import { readEnvFiles } from '../deployment'
import { withContract } from './contract'
import { CommandFailure, refusal } from './failure'

/** Whether `error` is the SDK failing to resolve, as opposed to a failure inside the server. */
export function isMissingMcpSdk(error: unknown): boolean {
  const { code, message } = (error ?? {}) as { code?: string, message?: string }
  return (code === 'ERR_MODULE_NOT_FOUND' || code === 'MODULE_NOT_FOUND') && typeof message === 'string' && message.includes(MCP_SDK)
}

/** Why the server will not start, or null when it may. */
export function mcpStartRefusal(rootDir: string, prod: boolean): string | null {
  if (!existsSync(rootDir)) return `${rootDir} does not exist: pass the project directory with --cwd.`
  if (!prod) return null
  const type = nonProductionDeployKey({ ...readEnvFiles(rootDir), ...process.env })
  return type
    ? `CONVEX_DEPLOY_KEY is a ${type} deployment key, and the Convex CLI would read that deployment instead of production.`
    : null
}

export const mcp = withContract('mcp', {
  sideEffects: ['writes the dev deployment', 'writes project files', 'writes provider accounts'],
  byFlag: { '--prod': ['reads only'] },
  data: null,
  exitCodes: {
    0: 'the client closed the connection',
    1: '@modelcontextprotocol/sdk is not installed',
    2: 'no such project directory, or with `--prod` a deploy key of another deployment',
  },
}, {
  meta: { name: 'mcp', description: 'Run the developer MCP server for your coding agent over stdio: doctor, the capabilities, the upgrade plan, the billing check, the dev inbox and the docs, each as its command\'s --json; fix, upgrade and env_push plan by default and write only with dry_run: false and confirm: true' },
  args: {
    prod: { type: 'boolean', description: 'Read production: the tools that read answer for it, and no tool that writes is listed', default: false },
  },
  async run({ args, rootDir }) {
    const refused = mcpStartRefusal(rootDir, args.prod)
    if (refused) throw refusal(refused)
    // Loaded here, not at the top: every other command runs without the SDK.
    const server = await import('../mcp/server').catch((error: unknown) => {
      if (!isMissingMcpSdk(error)) throw error
      throw new CommandFailure({ code: 'mcp-sdk-missing', message: `${MCP_SDK} is not installed: run \`npm install -D ${MCP_SDK}\` (or \`npx nuxt-backend init --agents\`, which adds it), then restart your agent.`, fix: `npm install -D ${MCP_SDK}` })
    })
    await server.runDeveloperMcp({ rootDir, prod: args.prod })
  },
})
