import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEVELOPER_MCP_NAME, runDeveloperMcp } from '../../src/mcp/server'

// The developer MCP server on its agent's end: this process's stdin and
// stdout, which carry the protocol and nothing else.

let rootDir: string
beforeEach(() => {
  rootDir = realpathSync(mkdtempSync(join(tmpdir(), 'developer-mcp-stdio-')))
})
afterEach(() => {
  rmSync(rootDir, { recursive: true, force: true })
  vi.restoreAllMocks()
})

describe('the developer MCP server on stdio', () => {
  it('speaks only the protocol on stdout, moves every log line to stderr, and stops when the client closes stdin', async () => {
    const stdin = new PassThrough()
    const stdout = new PassThrough()
    let written = ''
    stdout.setEncoding('utf8').on('data', (chunk: string) => {
      written += chunk
    })
    vi.spyOn(process, 'stdin', 'get').mockReturnValue(stdin as unknown as typeof process.stdin)
    vi.spyOn(process, 'stdout', 'get').mockReturnValue(stdout as unknown as typeof process.stdout)
    const errors: string[] = []
    vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => void errors.push(args.join(' ')))
    const original = { log: console.log, info: console.info, debug: console.debug, warn: console.warn }
    try {
      const serving = runDeveloperMcp({ rootDir, prod: true })
      const answers = () => written.split('\n').filter(Boolean).map(line => JSON.parse(line) as { id: number, result?: { serverInfo?: { name: string }, tools?: Array<{ name: string }> } })
      stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'agent', version: '0' } } })}\n`)
      await vi.waitFor(() => expect(answers().map(answer => answer.id)).toEqual([1]))
      expect(answers()[0]!.result!.serverInfo!.name).toBe(DEVELOPER_MCP_NAME)

      // Any line the tools' shared code logs lands on stderr, not in the protocol.
      console.log('a stray log line')
      console.warn('a stray warning')
      expect(errors).toEqual(['a stray log line', 'a stray warning'])

      stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`)
      stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' })}\n`)
      await vi.waitFor(() => expect(answers().map(answer => answer.id)).toEqual([1, 2]), { timeout: 15_000 })
      const names = answers()[1]!.result!.tools!.map(tool => tool.name)
      expect(names).toContain('doctor')
      // With --prod, no tool that writes.
      expect(names).not.toContain('fix')
      expect(written.split('\n').filter(Boolean).every(line => line.startsWith('{"'))).toBe(true)

      stdin.end()
      await serving
    }
    finally {
      Object.assign(console, original)
    }
  }, 30_000)
})
