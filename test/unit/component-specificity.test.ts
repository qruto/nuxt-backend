import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { transform } from 'lightningcss'
import type { Selector, SelectorComponent } from 'lightningcss'
import { describe, expect, it } from 'vitest'

// The shipped stylesheets style each component through its `data-*` hooks.
// A family's base rule for an element (every button of the sign-in form)
// must never outrank a hook that styles one of those elements: written as
// `[data-auth='form'] button` (an attribute and a type) it beat
// `[data-auth='submit']` (an attribute alone), and the primary buttons never
// took the accent in any app. A base rule wraps its family root in :where(),
// which adds nothing, so the hooks that come after it win.

const runtimeDir = fileURLToPath(new URL('../../src/runtime/', import.meta.url))
const stylesheets = (readdirSync(runtimeDir, { recursive: true }) as string[]).filter(name => name.endsWith('.css'))

/** Every style rule's selectors in a stylesheet, nested rules included, in source order. */
function selectorsOf(css: string, filename: string): Selector[][] {
  const rules: Selector[][] = []
  transform({ filename, code: Buffer.from(css), visitor: { Rule: { style(rule) {
    rules.push(rule.value.selectors)
  } } } })
  return rules
}

type Specificity = [number, number, number]

const add = (a: Specificity, b: Specificity): Specificity => [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
const compare = (a: Specificity, b: Specificity) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]

/** A selector's specificity, as Selectors Level 4 counts it. */
function specificity(selector: Selector): Specificity {
  return selector.reduce<Specificity>((sum, part) => add(sum, partSpecificity(part)), [0, 0, 0])
}

function partSpecificity(part: SelectorComponent): Specificity {
  switch (part.type) {
    case 'id': return [1, 0, 0]
    case 'class':
    case 'attribute': return [0, 1, 0]
    case 'type':
    case 'pseudo-element': return [0, 0, 1]
    case 'pseudo-class': {
      if (part.kind === 'where') return [0, 0, 0]
      if (part.kind === 'is' || part.kind === 'not' || part.kind === 'has') {
        return part.selectors.map(specificity).sort(compare).at(-1) ?? [0, 0, 0]
      }
      return [0, 1, 0]
    }
    default: return [0, 0, 0]
  }
}

/** The parts of a selector that count toward its specificity, :where() left out. */
const counted = (selector: Selector) => selector.filter(part => !(part.type === 'pseudo-class' && part.kind === 'where'))

describe('the component stylesheets', () => {
  it('count a :where() root as nothing, and an attribute or a type as itself', () => {
    const first = (css: string, index = 0) => selectorsOf(css, 'probe.css')[index]![0]!
    const probe = ':where([data-auth=\'form\']) button {} [data-auth=\'submit\'] {}'
    const hook = specificity(first(probe, 1))
    expect(specificity(first(probe))).toEqual([0, 0, 1])
    expect(hook).toEqual([0, 1, 0])
    expect(compare(specificity(first('[data-auth=\'form\'] button {}')), hook)).toBeGreaterThan(0)
  })

  it.each(stylesheets)('%s never adds a type to a hook outside :where()', (name) => {
    const css = readFileSync(join(runtimeDir, name), 'utf8')
    const offenders = selectorsOf(css, name).flat().filter((selector) => {
      const parts = counted(selector)
      return parts.some(part => part.type === 'type') && parts.some(part => part.type === 'attribute')
    })
    expect(offenders.map(selector => JSON.stringify(selector))).toEqual([])
  })

  it('lets the sign-in form\'s button hooks win over its button base', () => {
    const rules = selectorsOf(readFileSync(join(runtimeDir, 'auth/components/AuthForm.css'), 'utf8'), 'auth/components/AuthForm.css')
    const baseIndex = rules.findIndex(selectors => selectors.some(selector => selector.some(part => part.type === 'type' && part.name === 'button')))
    expect(baseIndex).toBeGreaterThan(-1)
    const base = specificity(rules[baseIndex]!.find(selector => selector.some(part => part.type === 'type'))!)
    for (const hook of ['submit', 'passkey-sign-in', 'back', 'skip']) {
      const index = rules.findIndex(selectors => selectors.some(selector => selector.length === 1 && selector[0]!.type === 'attribute' && selector[0]!.operation?.value === hook))
      expect(index, hook).toBeGreaterThan(baseIndex)
      const selector = rules[index]!.find(selector => selector[0]!.type === 'attribute' && selector[0]!.operation?.value === hook)!
      expect(compare(specificity(selector), base), hook).toBeGreaterThanOrEqual(0)
    }
  })
})

// Each component's stylesheet travels in its own chunk (`<style src>`), so
// two of them on one page load in whatever order the chunks do. Two rules
// in different files that give the same element the same property at the
// same specificity, with different values, would style it by that order:
// the page a person lands on would differ from the one they navigate to.
// The tokens and the shared rules load first on every page, so they are
// out of it.

interface Declared { file: string, subject: SelectorComponent[], context: string, weight: string, property: string, value: string }

/** Every declaration of a stylesheet, keyed by the element it styles: the selector's last compound, and the compounds before it. */
function declarations(css: string, file: string): Declared[] {
  const found: Declared[] = []
  transform({ filename: file, code: Buffer.from(css), visitor: { Rule: { style(rule) {
    for (const selector of rule.value.selectors) {
      const last = selector.findLastIndex(part => part.type === 'combinator')
      const subject = selector.slice(last + 1)
      const context = JSON.stringify(selector.slice(0, Math.max(last, 0)))
      const weight = specificity(selector).join(',')
      for (const declaration of rule.value.declarations?.declarations ?? []) {
        const value = declaration.value as { propertyId?: { property: string }, name?: string }
        const property = declaration.property === 'unparsed' || declaration.property === 'custom' ? value.propertyId?.property ?? value.name ?? declaration.property : declaration.property
        found.push({ file, subject, context, weight, property, value: JSON.stringify(declaration.value) })
      }
    }
  } } } })
  return found
}

const hook = (part: SelectorComponent) => part.type === 'attribute' && part.operation ? `[${part.name}${part.operation.operator === 'prefix' ? '^' : ''}=${part.operation.value}]` : JSON.stringify(part)

/**
 * The names an element styled by this compound answers to: the compound
 * itself, and, for a hook like `[data-auth='input-email']`, each prefix
 * rule (`[data-auth^='input-']`) that also reaches it, marked as such.
 */
function subjectKeys(subject: SelectorComponent[], prefixes: ReadonlyArray<{ name: string, value: string }>): Array<{ key: string, viaPrefix: boolean }> {
  const keys = [{ key: subject.map(hook).sort().join(''), viaPrefix: false }]
  subject.forEach((part, index) => {
    if (part.type !== 'attribute' || part.operation?.operator !== 'equal') return
    for (const prefix of prefixes) {
      if (prefix.name !== part.name || !part.operation.value.startsWith(prefix.value)) continue
      const widened = subject.map((other, at) => at === index ? `[${part.name}^=${prefix.value}]` : hook(other))
      keys.push({ key: widened.sort().join(''), viaPrefix: true })
    }
  })
  return keys
}

/** The pairs of files whose rules style one element by load order alone. */
function orderDependent(sheets: Array<{ file: string, css: string }>): string[] {
  const all = sheets.flatMap(({ file, css }) => declarations(css, file))
  const prefixes = all.flatMap(declared => declared.subject.flatMap(part => part.type === 'attribute' && part.operation?.operator === 'prefix' ? [{ name: part.name, value: part.operation.value }] : []))
  const byKey = new Map<string, Array<Declared & { viaPrefix: boolean }>>()
  for (const declared of all) {
    for (const { key, viaPrefix } of subjectKeys(declared.subject, prefixes)) {
      const full = `${key}|${declared.weight}|${declared.property}`
      byKey.set(full, [...byKey.get(full) ?? [], { ...declared, viaPrefix }])
    }
  }
  const found = new Set<string>()
  for (const [key, group] of byKey) {
    for (const a of group) {
      for (const b of group) {
        // Two hooks widened to one prefix are two elements, not one.
        if (a.viaPrefix && b.viaPrefix) continue
        const sameElement = a.context === b.context || a.context === '[]' || b.context === '[]'
        if (a.file < b.file && a.value !== b.value && sameElement) found.add(`${a.file} & ${b.file}: ${key.split('|').at(-1)} on ${key.split('|')[0]}`)
      }
    }
  }
  return [...found]
}

describe('the component stylesheets, in any load order', () => {
  it('finds two files that set one property on one hook at one specificity', () => {
    expect(orderDependent([
      { file: 'a.css', css: '[data-gift=\'hint\'] { font-size: 1rem }' },
      { file: 'b.css', css: '[data-gift=\'hint\'] { font-size: 2rem }' },
    ])).toHaveLength(1)
    // A prefix rule reaches the hook it starts.
    expect(orderDependent([
      { file: 'a.css', css: '[data-auth^=\'input-\'] { padding: 1px }' },
      { file: 'b.css', css: '[data-auth=\'input-code\'] { padding: 2px } [data-auth=\'other\'] { padding: 3px }' },
    ])).toEqual(['a.css & b.css: padding on [data-auth^=input-]'])
    // The same value, a higher specificity, or a root of each file's own: no matter the order.
    expect(orderDependent([
      { file: 'a.css', css: '[data-gift=\'hint\'] { font-size: 1rem; color: red } :where([data-gift=\'form\']) [data-gift=\'x\'] { gap: 0 }' },
      { file: 'b.css', css: '[data-gift=\'hint\'] { color: red } [data-gift=\'list\'] [data-gift=\'hint\'] { font-size: 2rem } :where([data-gift=\'list\']) [data-gift=\'x\'] { gap: 1px }' },
    ])).toEqual([])
  })

  it('never style one element by which chunk loaded last', () => {
    const sheets = stylesheets
      .filter(name => !/(?:^|\/)(?:tokens|shared)\.css$/.test(name))
      .map(name => ({ file: name.replaceAll('\\', '/'), css: readFileSync(join(runtimeDir, name), 'utf8') }))
    expect(sheets.length).toBeGreaterThan(90)
    expect(orderDependent(sheets)).toEqual([])
  })
})
