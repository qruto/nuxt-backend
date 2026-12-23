import { existsSync, readdirSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { DEVELOPER_MCP_SERVER, MCP_SERVER_NAME } from '../../src/agents'
import { DOCS_MCP_ENDPOINT } from '../../src/mcp/docs'
import { createDeveloperMcpServer } from '../../src/mcp/server'
import { DOCS_MCP_NAME, DOCS_MCP_URL } from '../../website/shared/docs-mcp'
import { contentFile, read } from './helpers'

// The developer MCP server (src/mcp/) and the agent plugin
// (.claude-plugin/marketplace.json) against the pages that describe them:
// Start › Coding agents: Developer MCP server, Agent files, and the plugin's section of the overview.

const page = read(contentFile('/docs/start/agents/developer-mcp'))
const plugin = read(contentFile('/docs/start/agents'))

/** Every tool name the server lists in a mode, with the providers' parts faked so nothing reaches out. */
async function toolNames(prod: boolean): Promise<string[]> {
  const { server, close } = createDeveloperMcpServer({
    rootDir: process.cwd(),
    prod,
    docs: { call: async () => ({ content: [] }), line: async () => null },
  })
  const handler = (server.server as unknown as { _requestHandlers: Map<string, (request: unknown, extra: unknown) => Promise<{ tools: Array<{ name: string }> }>> })._requestHandlers.get('tools/list')!
  const { tools } = await handler({ method: 'tools/list', params: {} }, {})
  await close()
  return tools.map(tool => tool.name)
}

describe('the developer MCP server page', () => {
  it('names every tool the server lists, and no other', async () => {
    const names = await toolNames(false)
    // The table's first column, one tool a row.
    const table = page.slice(page.indexOf('## Tools'), page.indexOf('## What it changes'))
    const documented = [...table.matchAll(/^\| `([a-z_]+)` \|/gm)].map(match => match[1]!)
    expect(documented).toEqual(names)
  })

  it('says --prod lists the reads alone, and names every write as one that plans first', async () => {
    const reads = await toolNames(true)
    const writes = (await toolNames(false)).filter(name => !reads.includes(name))
    expect(writes).toEqual(['fix', 'upgrade', 'env_push'])
    expect(page).toContain('`fix`, `upgrade` and `env_push` take `dry_run`, true by default')
    expect(page).toContain('no tool that writes is listed')
  })

  it('shows the .mcp.json entry init writes', () => {
    const entry = { [MCP_SERVER_NAME]: DEVELOPER_MCP_SERVER }
    const block = /```json \[\.mcp\.json\]\n([\s\S]*?)```/.exec(read(contentFile('/docs/start/agents/agent-files')))![1]!
    expect(JSON.parse(block)).toEqual({ mcpServers: entry })
    expect(page).toContain(`claude mcp add --scope project ${MCP_SERVER_NAME} -- ${DEVELOPER_MCP_SERVER.command} ${DEVELOPER_MCP_SERVER.args.join(' ')}`)
  })

  it('answers the docs tools from the docs MCP the site serves', () => {
    expect(DOCS_MCP_ENDPOINT).toBe(DOCS_MCP_URL)
  })
})

describe('the agent plugin', () => {
  const marketplace = JSON.parse(read('.claude-plugin/marketplace.json')) as {
    name: string
    plugins: Array<{ name: string, source: string, skills: string[], mcpServers: Record<string, { command?: string, args?: string[], type?: string, url?: string }> }>
  }
  const [entry] = marketplace.plugins

  it('is installed as the page says', () => {
    expect(plugin).toContain(`/plugin install ${entry!.name}@${marketplace.name}`)
    expect(plugin).toContain(`/plugin marketplace update ${marketplace.name}`)
    expect(marketplace.plugins).toHaveLength(1)
  })

  it('bundles the skills the package ships, from the repository, with no other files', () => {
    expect(entry!.source).toBe('./skills')
    expect(entry!.skills).toEqual(['./'])
    for (const name of readdirSync('skills')) expect(existsSync(`skills/${name}/SKILL.md`), name).toBe(true)
    // The plugin root holds no .mcp.json of its own: the servers are the entry's.
    expect(existsSync('skills/.mcp.json')).toBe(false)
  })

  it('bundles the developer MCP server and the docs MCP, under the names the page gives', () => {
    expect(entry!.mcpServers).toEqual({
      [MCP_SERVER_NAME]: DEVELOPER_MCP_SERVER,
      [DOCS_MCP_NAME]: { type: 'http', url: DOCS_MCP_URL },
    })
    expect(plugin).toContain(`\`${MCP_SERVER_NAME}\` and \`${DOCS_MCP_NAME}\``)
  })
})
