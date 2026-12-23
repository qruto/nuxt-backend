import { addComponent, addTemplate, type Resolver } from '@nuxt/kit'
import { REGISTERED_UI, uiPath } from '../../ui/registry'
import { type Composable, slashed } from './shared'

// UI, not a capability: the packaged components, the shell and what every
// page reads. The index (index.ts) registers what this file lists, in the
// order the module has always registered it.

/**
 * Every packaged component and part, by the name an app sees it under
 * (src/ui/registry.ts). A part is registered too: an app component of the
 * same name replaces it everywhere, since its parent renders it by name.
 */
export function registerComponents(resolver: Resolver): void {
  for (const entry of REGISTERED_UI) {
    const component = { name: entry.name, export: 'default', filePath: resolver.resolve(`./runtime/${uiPath(entry)}.vue`), ...(entry.global ? { global: true } : {}) }
    addComponent(entry.lazy ? lazily(component) : component)
  }
}

/** The app shell every page sits in. */
export const shell: readonly Composable[] = [
  { name: 'useAppShell', from: './runtime/shell/composables/use-app-shell' },
  { name: 'useGate', from: './runtime/shell/composables/use-gate' },
  { name: 'useBackendNotices', from: './runtime/shell/composables/use-backend-notices' },
  { name: 'useAccessDenied', from: './runtime/shell/composables/use-access-denied' },
  { name: 'useLegalProcessors', from: './runtime/shell/composables/use-legal' },
  { name: 'useLegalStorage', from: './runtime/shell/composables/use-legal' },
  { name: 'useLegalDetail', from: './runtime/shell/composables/use-legal' },
  { name: 'useLegalVersion', from: './runtime/shell/composables/use-legal' },
  { name: 'useLegalContactPoints', from: './runtime/shell/composables/use-legal' },
  { name: 'useLegalModeration', from: './runtime/shell/composables/use-legal' },
]

/** A backend error in words. */
export const errors: readonly Composable[] = [
  { name: 'getBackendError', from: './runtime/core/utils/backend-error' },
]

/** The module's config, labels and page paths. */
export const config: readonly Composable[] = [
  { name: 'useBackendConfig', from: './runtime/core/composables/use-backend-config' },
  { name: 'useLabels', from: './runtime/core/composables/use-labels' },
  { name: 'usePagePath', from: './runtime/core/composables/use-page-path' },
]

/** What `addComponent` takes for one of the package's components. */
interface PackageComponent {
  name: string
  export: string
  filePath: string
}

/**
 * Register a heavy component lazily, by passing its options through this:
 * `addComponent(lazily({ name, export, filePath }))`. It is registered from
 * a generated module that exports it, under its name, as an async component
 * over its file (a default export included), so its code is fetched when one
 * first renders: the server awaits it, and the browser's hydration waits for
 * it. Its type is still read from its own file. A component is heavy when it
 * brings a library of its own or its own code passes 10 kB gzipped
 * (CONTRIBUTING, "Budgets"); none registered above is, today.
 */
export function lazily(component: PackageComponent): PackageComponent & { declarationPath: string } {
  const filePath = slashed(component.filePath)
  const lazy = addTemplate({
    filename: `nuxt-backend/lazy/${component.name}.mjs`,
    getContents: () => lazyComponentModule(component.name, component.export, filePath),
  })
  return { name: component.name, export: component.name, filePath: lazy.dst, declarationPath: filePath }
}

/**
 * A string as a JavaScript literal for generated code: JSON, with the
 * characters that could end a script element or a line where JSON allows
 * them (`<`, `>`, U+2028, U+2029) escaped too.
 */
function codeLiteral(value: string): string {
  return JSON.stringify(value).replace(/[<>\u2028\u2029]/g, char => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`)
}

/**
 * The module a lazy component is registered from: `name`, an async
 * component over the `exported` export (`default` included) of the file at
 * `filePath`.
 */
export function lazyComponentModule(name: string, exported: string, filePath: string): string {
  if (!/^[A-Z][\w$]*$/.test(name)) throw new Error(`lazily: "${name}" is not a component name a module can export`)
  return [
    `import { defineAsyncComponent } from 'vue'`,
    `export const ${name} = defineAsyncComponent(() => import(${codeLiteral(filePath)}).then(module => module[${codeLiteral(exported)}]))`,
    '',
  ].join('\n')
}
