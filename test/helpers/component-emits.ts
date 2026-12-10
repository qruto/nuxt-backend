import { globSync, readFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'

// What each packaged component declares it emits, read from its source, and
// the listeners other code passes to it: in a template (`@event`,
// `v-on:event`) or in a render function's props (`onEvent`), so a renamed
// event can't leave a listener that never fires.

const root = fileURLToPath(new URL('../../', import.meta.url))

/** The events a browser fires on any element: a listener for one falls through to the root element. */
const DOM_EVENTS = new Set(['click', 'dblclick', 'keydown', 'keyup', 'focus', 'blur', 'focusin', 'focusout', 'input', 'change', 'submit', 'mouseenter', 'mouseleave', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'pointerenter', 'pointerleave', 'scroll', 'wheel', 'touchstart', 'touchend', 'contextmenu'])

/** `signed-in`, `signedIn` and `onSignedIn` read the same, as Vue matches them. */
export function eventKey(name: string): string {
  return name.replace(/-(\w)/g, (_, letter: string) => letter.toUpperCase())
}

/** The keys at the top level of the object or type literal that opens at `start` (`{`). */
function topLevelKeys(text: string, start: number): { keys: string[], end: number } {
  const keys: string[] = []
  let depth = 0
  let quote: string | null = null
  let atKey = true
  for (let index = start; index < text.length; index++) {
    const char = text[index]!
    if (quote) {
      if (char === '\\') index++
      else if (char === quote) quote = null
      continue
    }
    if (char === '/' && text[index + 1] === '*') {
      index = text.indexOf('*/', index + 2) + 1
      continue
    }
    if (char === '/' && text[index + 1] === '/') {
      index = text.indexOf('\n', index)
      continue
    }
    if (char === '{' || char === '(' || char === '[' || char === '<') {
      depth++
      if (depth === 1) atKey = true
      continue
    }
    if (char === '}' || char === ')' || char === ']' || (char === '>' && text[index - 1] !== '=')) {
      depth--
      if (depth === 0) return { keys, end: index }
      continue
    }
    if (depth === 1 && (char === ',' || char === ';' || char === '\n')) {
      atKey = true
      continue
    }
    if (depth === 1 && atKey && !/\s/.test(char)) {
      const key = /^(?:'([^']+)'|"([^"]+)"|([\w$]+))\s*(?=[:(,}]|\?:)/.exec(text.slice(index))
      if (key) keys.push(key[1] ?? key[2] ?? key[3]!)
      atKey = false
      if (char === '\'' || char === '"' || char === '`') quote = char
      continue
    }
    if (char === '\'' || char === '"' || char === '`') quote = char
  }
  return { keys, end: text.length }
}

/** The events one component file declares, by `defineEmits` and `defineModel`; `null` when it declares none. */
function declared(source: string): Set<string> | null {
  const events = new Set<string>()
  let found = false
  for (const call of source.matchAll(/defineEmits\s*(<|\(\s*[{[])/g)) {
    found = true
    const open = source.indexOf(call[1] === '<' ? '{' : call[1]!.trim().slice(-1), call.index!)
    if (source[open] === '[') {
      const end = source.indexOf(']', open)
      for (const name of source.slice(open, end).matchAll(/['"]([\w:-]+)['"]/g)) events.add(eventKey(name[1]!))
    }
    else {
      for (const key of topLevelKeys(source, open).keys) events.add(eventKey(key))
    }
  }
  for (const model of source.matchAll(/defineModel(?:<[^>]*>)?\(\s*(?:'([\w-]+)')?/g)) {
    found = true
    events.add(`update:${model[1] ?? 'modelValue'}`)
  }
  return found ? events : null
}

/** Every packaged component's declared events, by name. */
export function packageEmits(): Map<string, Set<string>> {
  const emits = new Map<string, Set<string>>()
  for (const file of globSync('src/runtime/**/*.vue', { cwd: root })) {
    if (file.includes('/pages/')) continue
    emits.set(basename(file, '.vue'), declared(readFileSync(join(root, file), 'utf8')) ?? new Set())
  }
  return emits
}

/** One listener passed to a packaged component. */
export interface Listener { file: string, component: string, event: string }

const pascal = (tag: string) => tag.replace(/(^|-)(\w)/g, (_, _dash: string, letter: string) => letter.toUpperCase())

/** The listeners on the component tags of a template (or of any text holding one, as a docs snippet). */
export function templateListeners(file: string, text: string, components: ReadonlySet<string>): Listener[] {
  const found: Listener[] = []
  for (const tag of text.matchAll(/<([A-Z]\w*|[a-z]\w*(?:-\w+)+)((?:\s(?:[^>"']|"[^"]*"|'[^']*')*?)?)\/?>/g)) {
    const component = pascal(tag[1]!)
    if (!components.has(component)) continue
    // Quoted values out of the way: a handler's own `@` or `on` never reads as a listener.
    const attributes = tag[2]!.replace(/"[^"]*"|'[^']*'/g, '""')
    for (const listener of attributes.matchAll(/\s(?:@|v-on:)([\w:-]+)/g)) {
      found.push({ file, component, event: listener[1]! })
    }
  }
  return found
}

/** The `on<Event>` props a render function or a `resolveComponent` binding passes to a packaged component. */
export function scriptListeners(file: string, text: string, components: ReadonlySet<string>): Listener[] {
  const found: Listener[] = []
  const imported = new Map<string, string>()
  for (const line of text.matchAll(/import\s+(\w+)\s+from\s+['"][^'"]*\/(\w+)\.vue['"]/g)) {
    if (components.has(line[2]!)) imported.set(line[1]!, line[2]!)
  }
  const at = (component: string, open: number) => {
    for (const key of topLevelKeys(text, open).keys) {
      const listener = /^on([A-Z][\w:-]*)$/.exec(key)
      if (listener) found.push({ file, component, event: listener[1]![0]!.toLowerCase() + listener[1]!.slice(1) })
    }
  }
  for (const call of text.matchAll(/\bh\(\s*(\w+)\s*,\s*\{/g)) {
    const component = imported.get(call[1]!) ?? (components.has(call[1]!) ? call[1]! : undefined)
    if (component) at(component, call.index! + call[0].length - 1)
  }
  for (const call of text.matchAll(/resolveComponent\(\s*'(\w+)'\s*\)\s*(?:,\s*props:\s*|\)?,\s*)\{/g)) {
    if (components.has(call[1]!)) at(call[1]!, call.index! + call[0].length - 1)
  }
  return found
}

/** The listeners that name an event their component does not declare. */
export function undeclared(listeners: Listener[], emits: Map<string, Set<string>>): string[] {
  return listeners
    .filter(({ component, event }) => {
      const name = event.split('.')[0]!
      if (name.startsWith('vue:') || DOM_EVENTS.has(name)) return false
      return !emits.get(component)!.has(eventKey(name))
    })
    .map(({ file, component, event }) => `${file}: <${component}> @${event}`)
}

/** Files of a project's own components: a name it defines itself is its own, not the package's. */
export function ownComponents(patterns: string[]): Set<string> {
  return new Set(patterns.flatMap(pattern => globSync(pattern, { cwd: root })).map(file => basename(file, '.vue')))
}

export { root as repoRoot }
