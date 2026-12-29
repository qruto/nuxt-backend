import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { declareConvexDependency, declareMcpSdkDependency, installDeclaredDependencies } from '../../src/setup'
import { peerDependencies } from '../../package.json'

vi.mock('node:child_process', () => ({ spawnSync: vi.fn(() => ({ status: 0 })) }))

// The install step links what setup declared with the project's own package
// manager: one literal command each, never a name it was handed.
describe('installDeclaredDependencies', () => {
  beforeEach(() => vi.mocked(spawnSync).mockClear())

  it.each(['npm', 'pnpm', 'yarn', 'bun'])('runs `%s install` in the project', (packageManager) => {
    expect(installDeclaredDependencies('/app', packageManager)).toBe(true)
    expect(spawnSync).toHaveBeenCalledWith(packageManager, ['install'], expect.objectContaining({ cwd: '/app', stdio: 'inherit' }))
  })

  it('runs nothing for another name', () => {
    for (const name of ['deno', 'npm; rm -rf /', 'pnpm install', '']) expect(installDeclaredDependencies('/app', name)).toBe(false)
    expect(spawnSync).not.toHaveBeenCalled()
  })

  it('marks the install, so a `nuxt prepare` it runs does not set the project up again', () => {
    installDeclaredDependencies('/app', 'npm')
    expect(vi.mocked(spawnSync).mock.calls[0]![2]!.env).toMatchObject({ NUXT_BACKEND_SETUP: '1', PATH: process.env.PATH })
  })

  it('says when the install failed', () => {
    vi.mocked(spawnSync).mockReturnValueOnce({ status: 1 } as ReturnType<typeof spawnSync>)
    expect(installDeclaredDependencies('/app', 'npm')).toBe(false)
  })
})

// The range an app gets for a peer it has not declared.
describe('the peers setup declares', () => {
  let app: string
  const write = (path: string, content: unknown) => {
    mkdirSync(join(app, path, '..'), { recursive: true })
    writeFileSync(join(app, path), JSON.stringify(content))
  }
  const declared = () => JSON.parse(readFileSync(join(app, 'package.json'), 'utf8')) as Record<string, Record<string, string>>

  beforeEach(() => {
    app = mkdtempSync(join(tmpdir(), 'nuxt-backend-peers-'))
    write('package.json', { name: 'app' })
  })
  afterEach(() => rmSync(app, { recursive: true, force: true }))

  it('follow the installed copy', () => {
    write('node_modules/convex/package.json', { name: 'convex', version: '1.50.3' })
    expect(declareConvexDependency(app)).toBe('^1.50.3')
    expect(declared().dependencies).toEqual({ convex: '^1.50.3' })
  })

  it('read the manifest at the package\'s root, whatever its exports answer', () => {
    // The MCP SDK's own layout: `./*` points into dist/esm, whose manifest has no version.
    write('node_modules/@modelcontextprotocol/sdk/package.json', { name: '@modelcontextprotocol/sdk', version: '1.32.1', exports: { './*': './dist/esm/*' } })
    write('node_modules/@modelcontextprotocol/sdk/dist/esm/package.json', { type: 'module' })
    expect(declareMcpSdkDependency(app)).toBe('^1.32.1')
    expect(declared().devDependencies).toEqual({ '@modelcontextprotocol/sdk': '^1.32.1' })
  })

  it('fall back to this package\'s own range', () => {
    expect(declareMcpSdkDependency(app)).toBe(peerDependencies['@modelcontextprotocol/sdk'])
    write('package.json', { name: 'app' })
    write('node_modules/@modelcontextprotocol/sdk/package.json', { name: '@modelcontextprotocol/sdk' })
    expect(declareMcpSdkDependency(app)).toBe(peerDependencies['@modelcontextprotocol/sdk'])
    // Another package under the SDK's name (an npm alias) says nothing about the SDK's version.
    write('package.json', { name: 'app' })
    write('node_modules/@modelcontextprotocol/sdk/package.json', { name: 'a-fork', version: '9.0.0' })
    expect(declareMcpSdkDependency(app)).toBe(peerDependencies['@modelcontextprotocol/sdk'])
  })
})
