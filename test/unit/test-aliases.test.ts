import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { HUBS, isTestCode, PUBLIC_ENTRIES, testAliasMap } from '../aliases'
import { repositoryFiles } from '../helpers/repository-files'

// The tests' alias map (test/aliases.ts) is the one place a test names a file
// in src/ it shares with many others. Vitest reads it directly; the two type
// programs read it through the `paths` the root nuxt.config.ts writes into
// .nuxt/tsconfig.json. These hold the generated tsconfig to the map (a stale
// `nuxt prepare` fails here, not as a type error somewhere else) and the
// tests to the names, so a moved file stays one line in the map.

const root = fileURLToPath(new URL('../../', import.meta.url)).replaceAll('\\', '/')
const read = (path: string) => ts.readConfigFile(root + path, ts.sys.readFile).config as { compilerOptions?: { paths?: Record<string, string[]> } }
const manifest = JSON.parse(readFileSync(`${root}package.json`, 'utf8')) as { exports: Record<string, unknown> }

/** A path without the extension TypeScript and Vite would add or swap: `x.ts`, `x.d.ts`, `x.js` and `x` are one module. */
const stem = (path: string) => path.replaceAll('\\', '/').replace(/\.(d\.)?m?[jt]s$/, '')

describe('the alias map', () => {
  it('names every public entry, from package.json exports', () => {
    const keys = Object.keys(manifest.exports).filter(key => key !== './package.json' && !key.endsWith('.js'))
    expect(PUBLIC_ENTRIES.map(entry => entry.key)).toEqual(keys)
    for (const entry of PUBLIC_ENTRIES) {
      expect(entry.specifier).toBe(entry.key === '.' ? 'nuxt-backend' : `nuxt-backend/${entry.key.slice(2)}`)
      expect(entry.source, entry.key).toMatch(/^src\/.+\.ts$/)
    }
  })

  it('lists hubs that exist, each a module no other name in the map points at', () => {
    const sources = new Set(PUBLIC_ENTRIES.map(entry => entry.source))
    for (const [name, path] of Object.entries(HUBS)) {
      expect(existsSync(root + path), `${name} → ${path}`).toBe(true)
      expect(sources.has(path), `${name} is the source of a public entry: import it as nuxt-backend/<subpath>`).toBe(false)
    }
    expect(new Set(Object.values(HUBS)).size).toBe(Object.keys(HUBS).length)
  })

  it('answers test code only: an app a test runs keeps the package its imports name', () => {
    for (const file of ['test/unit/test-aliases.test.ts', 'test/helpers/scaffold-backend.ts', 'test/convex-component/billing-flows.test.ts']) expect(isTestCode(root + file), file).toBe(true)
    // The scaffold and other fixtures, the website's backend (try-personas runs
    // it), a template, the package's own sources: `nuxt-backend/*` there is what
    // `exports` gives an app.
    for (const file of ['test/fixtures/registration/backend/backend.ts', 'website/backend/flags.ts', 'templates/panels/backend/flags.ts', 'src/module.ts', 'vitest.config.ts']) expect(isTestCode(root + file), file).toBe(false)
    expect(isTestCode(undefined)).toBe(false)
  })

  it('takes no name Nuxt already generates', () => {
    const ours = testAliasMap('types')
    const nuxt = Object.keys(read('.nuxt/tsconfig.json').compilerOptions?.paths ?? {}).filter(key => !ours.has(key))
    for (const name of ours.keys()) {
      const shadowing = nuxt.filter(key => key === name || (key.endsWith('/*') && name.startsWith(key.slice(0, -1))))
      expect(shadowing, name).toEqual([])
    }
  })
})

describe('the type programs', () => {
  it('resolve every alias to the file the tests run, through .nuxt/tsconfig.json', () => {
    const paths = read('.nuxt/tsconfig.json').compilerOptions?.paths ?? {}
    const resolved = Object.fromEntries([...testAliasMap('types').keys()].map(name => [name, paths[name]?.map(target => stem(resolve(`${root}.nuxt`, target)))]))
    const expected = Object.fromEntries([...testAliasMap('types')].map(([name, path]) => [name, [stem(root + path)]]))
    // A mismatch here is a stale prepare: run `pnpm dev:prepare`.
    expect(resolved).toEqual(expected)
  })

  it('declare no paths of their own, which would replace the inherited map', () => {
    expect(read('tsconfig.json').compilerOptions?.paths).toBeUndefined()
    expect(read('test/types/tsconfig.json').compilerOptions?.paths).toBeUndefined()
  })
})

/** Every module specifier a test file writes in code: imports, re-exports, dynamic imports, `import()` types and the `vi` module helpers. */
function specifiers(file: string, text: string): { text: string, line: number, mock: boolean }[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  const found: { text: string, line: number, mock: boolean }[] = []
  const add = (node: ts.StringLiteralLike, mock = false) => found.push({ text: node.text, line: source.getLineAndCharacterOfPosition(node.getStart()).line + 1, mock })
  const visit = (node: ts.Node) => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) add(node.moduleSpecifier)
    else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal)) add(node.argument.literal)
    else if (ts.isCallExpression(node) && node.arguments[0] && ts.isStringLiteralLike(node.arguments[0])) {
      const callee = node.expression
      if (callee.kind === ts.SyntaxKind.ImportKeyword) add(node.arguments[0])
      else if (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) && callee.expression.text === 'vi' && /^(?:do)?(?:mock|unmock)$|^import(?:Actual|Mock)$/.test(callee.name.text)) add(node.arguments[0], /mock$/i.test(callee.name.text))
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return found
}

/** The repository file a relative specifier names, the way the bundler finds it. */
function target(file: string, specifier: string): string | null {
  const base = resolve(root, dirname(file), specifier)
  for (const candidate of [base, `${base}.ts`, `${base}/index.ts`, base.replace(/\.js$/, '.ts')]) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return relative(root, candidate).replaceAll('\\', '/')
  }
  return null
}

describe('the tests', () => {
  // Fixtures are apps of their own (a real Nuxt or the scaffold's backends
  // resolves them, not Vitest), so they keep their own paths.
  const files = repositoryFiles().filter(file => /^test\/.+\.m?ts$/.test(file) && !file.startsWith('test/fixtures/'))
  const names = new Map<string, string>([...testAliasMap('run')].filter(([name]) => !name.startsWith('#dist/')).map(([name, path]) => [path, name]))

  const texts = new Map(files.map(file => [file, readFileSync(root + file, 'utf8')]))
  /** The files whose text holds the string at all: only those are parsed, which keeps a run under coverage quick. */
  const mentioning = (pattern: RegExp) => files.filter(file => pattern.test(texts.get(file)!))

  it('import a shared module by its name in the map, never by a relative path', () => {
    const quoted = /['"](\.\.?\/[^'"\n]+)['"]/g
    const suspects = files.filter(file => [...texts.get(file)!.matchAll(quoted)].some(([, text]) => names.has(target(file, text!) ?? '')))
    const relativeImports = suspects.flatMap(file => specifiers(file, texts.get(file)!)
      .filter(({ text }) => text.startsWith('.'))
      .flatMap(({ text, line }) => {
        const path = target(file, text)
        const name = path && names.get(path)
        return name ? [`${file}:${line} imports '${text}': write '${name}'`] : []
      }))
    expect(relativeImports).toEqual([])
  })

  it('mock the build the scaffold runs as #dist/<subpath>, not the source', () => {
    // In the convex-component project the scaffold's backends load the
    // package's build: a mock of `nuxt-backend/<subpath>` replaces the
    // source, which they never import, and silently leaves them alone.
    // Most files here import the package; only one that mocks it is parsed.
    const mocksPackage = /mock\s*(?:<[^;{]*>\s*)?\([^'"`]*['"`]nuxt-backend/i
    const sourceMocks = mentioning(mocksPackage).filter(file => file.startsWith('test/convex-component/')).flatMap(file => specifiers(file, texts.get(file)!)
      .filter(({ text, mock }) => mock && /^nuxt-backend(?:\/|$)/.test(text))
      .map(({ text, line }) => `${file}:${line} mocks '${text}'`))
    expect(sourceMocks).toEqual([])
  })
})
