import { globSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { packageEmits, repoRoot, templateListeners, undeclared } from '../helpers/component-emits'
import { aheadOfCode } from './helpers'

// A docs snippet that listens to a packaged component names an event the
// component declares, as test/unit/component-listeners.test.ts holds the
// code to: a renamed event otherwise leaves a snippet that copies into a
// listener that never fires. A page ahead of the code is skipped.

const emits = packageEmits()
const components = new Set(emits.keys())

describe('the docs snippets', () => {
  it('listen only for events the packaged components declare', () => {
    const files = globSync('website/content/docs/**/*.md', { cwd: repoRoot }).filter(file => !aheadOfCode(file))
    const listeners = files.flatMap((file) => {
      const text = readFileSync(join(repoRoot, file), 'utf8')
      const blocks = [...text.matchAll(/```vue[^\n]*\n([\s\S]*?)```/g)].map(block => block[1]!)
      return blocks.flatMap(block => templateListeners(file, block, components))
    })
    expect(listeners.length).toBeGreaterThan(8)
    expect(undeclared(listeners, emits)).toEqual([])
  })
})
