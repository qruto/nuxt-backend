import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { noDeploymentMessage, reachesHost } from '../../src/convex-hosts'
import { outputTail, projectBin, runProjectBin } from '../../src/project-bin'

// Real scripts run by this Node, as the app's own Nuxt and Vitest are.

let rootDir: string
beforeEach(() => {
  rootDir = mkdtempSync(join(tmpdir(), 'nuxt-backend-bin-'))
})
afterEach(() => rmSync(rootDir, { recursive: true, force: true }))

function script(text: string): string {
  const file = join(rootDir, 'cli.mjs')
  writeFileSync(file, text)
  return file
}

describe('a CLI the project installed', () => {
  it('is found by its package, under the first name the package declares', () => {
    const declare = (bin?: unknown) => {
      mkdirSync(join(rootDir, 'node_modules/tool'), { recursive: true })
      writeFileSync(join(rootDir, 'node_modules/tool/package.json'), JSON.stringify({ name: 'tool', bin }))
      return projectBin(rootDir, 'tool', ['tool', 'toolbox'])?.replaceAll('\\', '/')
    }
    expect(projectBin(rootDir, 'tool')).toBeUndefined()
    expect(declare('one.mjs')).toMatch(/node_modules\/tool\/one\.mjs$/)
    expect(declare({ toolbox: 'two.mjs' })).toMatch(/node_modules\/tool\/two\.mjs$/)
    expect(declare()).toBeUndefined()
  })

  it('answers what it printed on both streams, without its colours', async () => {
    const run = await runProjectBin(rootDir, script('process.stdout.write("\\u001B[31mred\\u001B[0m"); process.stderr.write(process.env.CI + process.argv[2]); process.exitCode = 3'), ['x'], { timeout: 20_000 })
    expect(run).toEqual({ ok: false, timedOut: false, output: 'red\n1x' })
  })

  it('is stopped once its time is over', async () => {
    const run = await runProjectBin(rootDir, script('setInterval(() => {}, 1000)'), [], { timeout: 300 })
    expect(run).toMatchObject({ ok: false, timedOut: true })
  })

  it('rejects when it cannot start', async () => {
    await expect(runProjectBin(join(rootDir, 'gone'), script(''), [], { timeout: 20_000 })).rejects.toThrow('ENOENT')
  })

  it('keeps the end of an output too long to hold', async () => {
    const { ok, output } = await runProjectBin(rootDir, script('process.stdout.write("x".repeat(40_000_000) + "the end")'), [], { timeout: 20_000 })
    expect(ok).toBe(true)
    expect(output.length).toBeLessThan(33_000_000)
    expect(outputTail(output.slice(-20))).toMatch(/the end$/)
  })
})

describe('the hosts a new deployment needs', () => {
  it('reads a host that refuses the connection as out of reach', async () => {
    expect(await reachesHost(rootDir, 'localhost:1')).toBe(false)
  })

  it('names them all, whichever one is blocked', async () => {
    for (const reached of [true, false]) {
      expect(await noDeploymentMessage(true, async () => reached)).toContain('version.convex.dev, github.com, *.githubusercontent.com')
      expect(await noDeploymentMessage(false, async () => reached)).toContain('api.convex.dev, auth.convex.dev')
    }
  })
})
