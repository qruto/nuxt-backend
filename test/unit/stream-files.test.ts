import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { backendLayoutFindings } from '../../src/api-doctor'
import { streamFiles } from '../../src/backend-sources'
import { managedFilesFinding } from '../../src/managed-files'
import { keepManagedFiles, watchManagedFiles } from '../../src/scaffold'
import { BACKEND_FILE_TEMPLATES, MANAGED_FILE_TEMPLATES, managedTemplates } from '../../src/templates'

// `/ai/stream` finds the streams of the files `http.ts` loads. The managed
// one imports every file of the app that defines an `ai.stream`, found by
// reading its text; for an `http.ts` the app owns, `doctor` says which
// import is missing.

const STREAM = 'import { backend } from \'./backend\'\nexport const { start, body } = backend.ai.stream({ name: \'echo\', args: {}, handler: async () => {} })\n'

let rootDir: string
beforeEach(() => {
  rootDir = mkdtempSync(join(tmpdir(), 'stream-files-'))
  for (const [file, text] of Object.entries({ ...BACKEND_FILE_TEMPLATES, ...MANAGED_FILE_TEMPLATES })) write(file, text)
})
afterEach(() => rmSync(rootDir, { recursive: true, force: true }))

function write(file: string, text: string) {
  const path = join(rootDir, 'backend', file)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
}
const remove = (file: string) => rmSync(join(rootDir, 'backend', file), { recursive: true })
const read = (file: string) => readFileSync(join(rootDir, 'backend', file), 'utf8')
const found = () => streamFiles(rootDir).map(({ specifier }) => specifier)
/** The files `http.ts` loads for their effect. */
const imports = () => [...read('http.ts').matchAll(/^import '(.+)'$/gm)].map(([, specifier]) => specifier)

describe('the files that define an ai.stream', () => {
  it.each([
    ['called on the backend', 'export const { start, body } = backend.ai.stream({ name: \'echo\' })\n'],
    ['taken off the capability', 'const { stream } = backend.ai\nexport const { start, body } = stream({ allow: \'guests\', name: \'echo\' })\n'],
    ['taken off it under another name', 'const { stream: define } = backend.ai\nexport const { start, body } = define({ name: \'echo\' })\n'],
    ['taken off the backend', 'const { ai: { stream: define } } = backend\nexport const { start, body } = define({ name: \'echo\' })\n'],
    ['kept under another name', 'const define = backend.ai.stream\nexport const { start, body } = define({ name: \'echo\' })\n'],
    ['of a capability under another name', 'const tools = backend.ai\nconst { stream } = tools\nexport const { start, body } = stream({ name: \'echo\' })\n'],
  ])('are found by a stream %s', (_, code) => {
    write('echo.ts', `import { backend } from './backend'\n${code}`)
    expect(found()).toEqual(['./echo'])
  })

  it.each([
    ['an agent of the AI SDK', 'export const answer = async () => { const { stream } = await agent.stream({ prompt: \'Hi\' }); return stream }\n'],
    ['a stream read from a call', 'const { stream } = ai.read()\nexport const body = stream\n'],
    ['a comment', '// const { stream } = backend.ai\n'],
  ])('are not told by %s', (_, code) => {
    write('echo.ts', code)
    expect(found()).toEqual([])
  })

  it('leave out what http.ts must not load, and what loads itself', () => {
    // Convex leaves out a file with a second dot in its name, and a Node file holds no stream.
    write('story.test.ts', STREAM)
    write('node.ts', `'use node'\n${STREAM}`)
    write('strict.ts', `'use strict';\n"use node";\n${STREAM}`)
    write('_generated/api.ts', STREAM)
    write('backend.ts', `${read('backend.ts')}\nexport const { start, body } = backend.ai.stream({ name: 'echo' })\n`)
    write('http.ts', `${STREAM}export { default } from 'nuxt-backend/http'\n`)
    expect(found()).toEqual([])
    write('ai/story.js', STREAM)
    expect(found()).toEqual(['./ai/story'])
  })

  it.skipIf(process.platform === 'win32')('are looked for past a link whose file is gone', () => {
    symlinkSync(join(rootDir, 'gone.ts'), join(rootDir, 'backend/a-link.ts'))
    expect(found()).toEqual([])
    write('echo.ts', STREAM)
    expect(found()).toEqual(['./echo'])
  })
})

describe('the managed http.ts', () => {
  const kept = () => keepManagedFiles(rootDir, () => {})

  it('imports each of them, and none when there is none', () => {
    expect(kept()).toEqual([])
    expect(imports()).toEqual(['./backend'])

    write('echo.ts', STREAM)
    // `doctor` says so, and what it names writes it.
    expect(managedFilesFinding(rootDir, managedTemplates(rootDir))).toEqual([expect.objectContaining({ status: 'warn', message: expect.stringContaining('backend/http.ts') })])
    expect(kept()).toEqual(['backend/http.ts'])
    expect(imports()).toEqual(['./backend', './echo'])
    // Its marker is its own text's, so no command takes it for a person's edit.
    expect(managedFilesFinding(rootDir, managedTemplates(rootDir))).toEqual([expect.objectContaining({ status: 'pass' })])
    expect(kept()).toEqual([])

    write('ai/story.ts', STREAM)
    expect(kept()).toEqual(['backend/http.ts'])
    expect(imports()).toEqual(['./backend', './ai/story', './echo'])
    expect(read('http.ts')).toContain('export { default } from \'nuxt-backend/http\'')

    // A deleted one leaves no import behind, which would fail the push.
    remove('echo.ts')
    remove('ai')
    expect(kept()).toEqual(['backend/http.ts'])
    expect(read('http.ts')).toBe(MANAGED_FILE_TEMPLATES['http.ts'])
  })

  it('is kept while `nuxt-backend dev` runs: an import comes with its file, and goes with it', async () => {
    const logged: string[] = []
    const stop = watchManagedFiles(rootDir, line => logged.push(line))
    try {
      // The watcher of a directory may miss a write made as it starts, so the file is saved until one is seen.
      await vi.waitFor(() => {
        write('echo.ts', STREAM)
        expect(imports()).toEqual(['./backend', './echo'])
      }, { timeout: 10_000, interval: 300 })
      remove('echo.ts')
      await vi.waitFor(() => expect(imports()).toEqual(['./backend']), { timeout: 10_000, interval: 100 })
    }
    finally {
      stop()
    }
    expect(logged).toEqual(Array.from({ length: 2 }, () => '[nuxt-backend] Updated backend/http.ts to the package\'s text for this app'))
  }, 20_000)

  it('does not end `nuxt-backend dev` when a check of the directory fails', async () => {
    write('echo.ts', STREAM)
    remove('http.ts')
    mkdirSync(join(rootDir, 'backend/http.ts'))
    const logged: string[] = []
    const stop = watchManagedFiles(rootDir, line => logged.push(line))
    try {
      await vi.waitFor(() => {
        write('echo.ts', STREAM)
        expect(logged.join('\n')).toContain('Could not check the functions directory')
      }, { timeout: 10_000, interval: 300 })
    }
    finally {
      stop()
    }
  }, 20_000)
})

describe('stream-imports', () => {
  const OWN = 'import \'./backend\'\nexport { default } from \'nuxt-backend/http\'\n'
  const finding = async () => (await backendLayoutFindings(rootDir)).filter(({ id }) => id === 'stream-imports')

  it('says which import an http.ts of the app\'s own is missing', async () => {
    write('http.ts', OWN)
    expect(await finding()).toEqual([])
    write('echo.ts', STREAM)
    write('ai/story.ts', STREAM)
    expect(await finding()).toEqual([expect.objectContaining({
      status: 'warn',
      message: 'backend/http.ts loads no file that defines an ai.stream, so /ai/stream answers "Unknown stream handler" for the streams it misses.',
      fixHint: 'Add to backend/http.ts: import \'./ai/story\'; import \'./echo\'',
    })])
    write('http.ts', `import './echo'\n${OWN}`)
    expect(await finding()).toEqual([expect.objectContaining({ status: 'warn', message: expect.stringContaining('does not load every file'), fixHint: 'Add to backend/http.ts: import \'./ai/story\'' })])
  })

  it('passes one that loads them, itself or through a file it imports, whichever way it is written', async () => {
    write('echo.ts', STREAM)
    write('ai/story.ts', STREAM)
    write('ai/index.ts', 'export * from \'./story\'\n')
    write('http.ts', `import { start } from "./echo.js"\nimport './ai'\nvoid start\n${OWN}`)
    expect(await finding()).toEqual([expect.objectContaining({ status: 'pass', message: 'backend/http.ts loads each file that defines an ai.stream.' })])
    // An import after a type is one all the same.
    write('http.ts', `export type Output = { id: number }\nimport './echo'\nimport './ai'\n${OWN}`)
    expect(await finding()).toEqual([expect.objectContaining({ status: 'pass' })])
  })

  it.each([
    ['an import of types', 'import type { start } from \'./echo\'\n'],
    ['an import whose names are all types', 'import { type start } from \'./echo\'\n'],
    ['a re-export of types', 'export type * from \'./echo\'\nexport { type start } from \'./echo\'\n'],
    ['a comment', '// import \'./echo\'\n'],
    ['a string', 'export const help = "import \'./echo\'"\n'],
  ])('takes no file as loaded by %s', async (_, code) => {
    write('echo.ts', STREAM)
    write('http.ts', `${code}${OWN}`)
    expect(await finding()).toEqual([expect.objectContaining({ status: 'warn', fixHint: 'Add to backend/http.ts: import \'./echo\'' })])
  })

  it('has nothing to say of the managed one, which imports them all, and reads one edited by hand as the app\'s own', async () => {
    write('echo.ts', STREAM)
    expect(await finding()).toEqual([])
    write('http.ts', `${MANAGED_FILE_TEMPLATES['http.ts']}// mine\n`)
    expect(await finding()).toEqual([expect.objectContaining({ status: 'warn', fixHint: 'Add to backend/http.ts: import \'./echo\'' })])
  })
})
