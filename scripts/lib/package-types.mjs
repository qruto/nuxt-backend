// @ts-check
// The declarations an app can reach, for the pack step that drops the rest
// (scripts/slim-package.mjs) and the tarball gate that proves none
// it needs is gone (scripts/check-tarball.mjs).
//
// Node and TypeScript import nothing `exports` does not name, so an app reaches
// a declaration in two ways: from an export's `types`, or from a file of
// `dist/runtime`, which the module registers by its path (a composable, a
// component, the `#backend/runtime` alias). Every other one served the build.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, posix } from 'node:path'

const DECLARATION = /\.d\.(?:vue\.)?[mc]?ts$|\.vue\.d\.ts$/

/** A relative path a declaration names: `from`, `import()`, a bare import, or a reference. */
const SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\bpath=)["'](\.{1,2}\/[^"']+)["']/g

/** Every declaration file under `dist`, relative to the package's root. @param {string} root */
export function declarations(root) {
  return readdirSync(join(root, 'dist'), { recursive: true, encoding: 'utf8' })
    .map(file => posix.join('dist', file.split('\\').join('/')))
    .filter(file => DECLARATION.test(file))
}

/**
 * The declaration `specifier` means in `from`, as TypeScript finds it; the first
 * candidate when no file is there. `undefined` for a file that has no types of
 * its own (a stylesheet, JSON).
 * @param {string} root
 * @param {string} from
 * @param {string} specifier
 */
function resolveDeclaration(root, from, specifier) {
  const target = posix.join(posix.dirname(from), specifier)
  if (/\.(?:css|json)$/.test(target)) return undefined
  const bare = target.replace(/\.m?js$/, '')
  const candidates = DECLARATION.test(target)
    ? [target]
    : target.endsWith('.vue')
      ? [target.replace(/\.vue$/, '.d.vue.ts')]
      : [`${bare}.d.ts`, `${bare}.d.mts`, `${bare}/index.d.ts`]
  return { file: candidates.find(file => existsSync(join(root, file))), wanted: candidates[0] }
}

/**
 * The declarations an app reaches, and the imports among them that lead to no
 * file.
 * @param {string} root The package's root: a checkout after a build, or an unpacked tarball.
 * @returns {{ reached: Set<string>, broken: string[] }} The files reached, and each broken import with the file that names it.
 */
export function reachDeclarations(root) {
  const { exports } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  const queue = declarations(root).filter(file => file.startsWith('dist/runtime/') && !file.endsWith('.vue.d.ts'))
  for (const target of Object.values(exports)) if (typeof target === 'object' && target.types) queue.push(posix.normalize(target.types))
  const reached = new Set(queue)
  /** @type {string[]} */
  const broken = []
  for (let file = queue.pop(); file; file = queue.pop()) {
    // Without its doc comments, whose examples import an app's own files.
    const code = readFileSync(join(root, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    for (const [, specifier] of code.matchAll(SPECIFIER)) {
      const found = resolveDeclaration(root, file, /** @type {string} */ (specifier))
      if (!found) continue
      if (!found.file) broken.push(`${file} imports ${specifier}, and there is no ${found.wanted}`)
      else if (!reached.has(found.file)) {
        reached.add(found.file)
        queue.push(found.file)
      }
    }
  }
  return { reached, broken }
}
