import { runInThisContext } from 'node:vm'
import ts from 'typescript'
import * as vue from 'vue'
import { compileScript, parse } from 'vue/compiler-sfc'
import { renderToString } from 'vue/server-renderer'
import * as shared from '../../website/shared/console'
import * as home from '../../website/shared/home'
import * as pixels from '../../website/shared/pixels'
import * as pm from '../../website/shared/pm'
import { read } from './helpers'

/** The Vue functions Nuxt auto-imports that the site's components call. */
const AUTO_IMPORTS = ['computed', 'nextTick', 'onBeforeUnmount', 'onMounted', 'ref', 'useId', 'useTemplateRef', 'watch'] as const

/**
 * A website component compiled as Nuxt compiles it, its template inlined,
 * with Nuxt's auto-imported Vue functions in scope. `modules` stands in for
 * what it imports besides `vue` (`~~/shared/console`), and `globals` for
 * the site's own auto-imports (`useCopy`). Components it uses are resolved
 * by name from the app that renders it.
 */
export function component(file: string, modules: Record<string, unknown> = {}, globals: Record<string, unknown> = {}): vue.Component {
  const { descriptor } = parse(read(file), { filename: file })
  const { content } = compileScript(descriptor, { id: file, inlineTemplate: true })
  const { outputText } = ts.transpileModule(content, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } })
  const module = { exports: {} as { default?: vue.Component } }
  const load = (id: string) => {
    if (id === 'vue') return vue
    if (id in modules) return modules[id]
    throw new Error(`${file} imports ${id}`)
  }
  const scope = { ...Object.fromEntries(AUTO_IMPORTS.map(name => [name, vue[name]])), ...globals }
  runInThisContext(`(function (require, module, exports, ${Object.keys(scope).join(', ')}) {\n${outputText}\n})`)(load, module, module.exports, ...Object.values(scope))
  return module.exports.default!
}

/** NuxtLink as an anchor; the attributes a key passes fall through onto it. */
export const NuxtLink = vue.defineComponent({
  props: { to: { type: null, required: true } },
  setup: (props, { slots }) => () => vue.h('a', { href: String(props.to) }, slots.default?.()),
})

/** A Nuxt UI icon as the name it draws. */
export const UIcon = vue.defineComponent({
  props: { name: { type: String, required: true } },
  setup: props => () => vue.h('span', { 'data-icon': props.name }),
})

/** The site's part components, compiled from website/components, by the names Nuxt registers them under. */
export function parts(): Record<string, vue.Component> {
  return Object.fromEntries(['Key', 'Lcd', 'Led', 'Strip'].map(name => [name, component(`website/components/${name}.vue`)]))
}

/** The rows the home console's LCD draws for a capability: the command, each finding and its fix, the summary. */
export function lcdRowCount(capability: string): number {
  const { lines } = shared.CONSOLE_RUNS.find(entry => entry.capability === capability)!
  return 2 + lines.length + lines.filter(line => line.fixHint).length
}

/** What a component that follows the reader's package manager imports and calls, on npm. */
export const npm = { modules: { '~~/shared/pm': pm }, globals: { usePackageManager: () => ({ pm: vue.ref('npm') }) } }

/**
 * The homepage console (home/Doctor.vue), open on `capability`, and the
 * parts it is built from, its command line named and no more; `from` stands in for the page's runs. The console
 * opens on the first run with something to say, else on the first of all, so
 * the other runs that have something to say are left out.
 */
export function homeConsole(capability: string, from: readonly shared.ConsoleRun[] = shared.CONSOLE_RUNS): { root: vue.Component, components: Record<string, vue.Component> } {
  const quiet = (run: shared.ConsoleRun) => run.lines.every(line => line.status === 'pass')
  const runs = from.filter(run => run.capability === capability || quiet(run))
    .sort((a, b) => Number(b.capability === capability) - Number(a.capability === capability))
  const root = component('website/components/home/Doctor.vue', { ...npm.modules, '~~/shared/console': { ...shared, CONSOLE_RUNS: runs }, '~~/shared/home': home, '~~/shared/pixels': pixels }, { ...npm.globals, usePlayOnce: () => ({ stop: () => {} }), prefersStill: () => true })
  return { root, components: { ...parts(), HomeSectionHead: component('website/components/home/SectionHead.vue'), HomePixels: vue.defineComponent(() => () => vue.h('svg')), HomeCommandLine: vue.defineComponent({ props: { command: String }, setup: props => () => vue.h('code', props.command) }) } }
}

/** `root` rendered on the server, with `components` registered by name. */
export async function renderComponent(root: vue.Component, props: Record<string, unknown> = {}, components: Record<string, vue.Component> = {}, text?: string): Promise<string> {
  const app = vue.createSSRApp({ render: () => vue.h(root, props, text === undefined ? undefined : { default: () => text }) })
  for (const [name, part] of Object.entries({ NuxtLink, UIcon, ...components })) app.component(name, part)
  return renderToString(app)
}
