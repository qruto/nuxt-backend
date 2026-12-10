import { globSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { type Listener, ownComponents, packageEmits, repoRoot, scriptListeners, templateListeners, undeclared } from '../helpers/component-emits'

// Every listener the package's own code, the website, Panels, the templates,
// the examples and the test fixtures pass to a packaged component names an
// event that component declares. A renamed event otherwise leaves a listener
// that never fires, and no test of the component itself notices.

const emits = packageEmits()

/** The projects that render packaged components, with the components each defines itself (those replace the package's). */
const PROJECTS: Array<{ files: string[], own: string[] }> = [
  { files: ['src/runtime/**/*.{vue,ts}'], own: [] },
  { files: ['website/{pages,components,layouts,app}/**/*.vue', 'website/{app,error}.vue'], own: ['website/components/**/*.vue', 'website/app/components/**/*.vue'] },
  ...globSync('templates/*/app', { cwd: repoRoot }).map(app => ({ files: [`${app}/**/*.vue`], own: [`${app}/components/**/*.vue`] })),
  ...globSync('examples/*/app', { cwd: repoRoot }).map(app => ({ files: [`${app}/**/*.vue`], own: [`${app}/components/**/*.vue`] })),
  { files: ['test/fixtures/**/*.{ts,vue}'], own: [] },
]

function listeners(): Listener[] {
  return PROJECTS.flatMap(({ files, own }) => {
    const theirs = ownComponents(own)
    const components = new Set([...emits.keys()].filter(name => !theirs.has(name)))
    return files.flatMap(pattern => globSync(pattern, { cwd: repoRoot, exclude: ['**/node_modules/**', '**/.nuxt/**', '**/.output/**'] })).flatMap((file) => {
      const text = readFileSync(join(repoRoot, file), 'utf8')
      return [...templateListeners(file, text, components), ...scriptListeners(file, text, components)]
    })
  })
}

describe('the listeners on packaged components', () => {
  it('read the events each component declares', () => {
    expect(emits.get('AuthForm')).toEqual(new Set(['signedIn', 'error', 'stepChanged']))
    expect(emits.get('ConsentPromptDialog')).toEqual(new Set(['tick', 'submit', 'later', 'update:age']))
    expect(emits.get('PricingTable')).toContain('update:interval')
  })

  it('find a listener in a template, a render function and a resolveComponent binding', () => {
    const components = new Set(['AuthForm', 'CancelFlow'])
    expect(templateListeners('a.vue', '<AuthForm title="Hi" :on="x > 1" @signed-in="go" v-on:error.once="(e) => show(e)" />\n<auth-form @step-changed="s" />', components).map(item => item.event))
      .toEqual(['signed-in', 'error', 'step-changed'])
    expect(scriptListeners('a.ts', 'import AuthForm from \'../AuthForm.vue\'\nh(AuthForm, { title: \'x\', onSignedIn: () => {}, nested: { onIgnored: 1 } })', components).map(item => item.event))
      .toEqual(['signedIn'])
    expect(scriptListeners('a.ts', 'return { is: resolveComponent(\'CancelFlow\'), props: { id, onClose: () => close(), onCanceled } }', components).map(item => item.event))
      .toEqual(['close', 'canceled'])
  })

  it('flag a listener for an event its component does not declare', () => {
    const found = [{ file: 'a.vue', component: 'CancelFlow', event: 'close' }, { file: 'a.vue', component: 'CancelFlow', event: 'closed' }, { file: 'a.vue', component: 'CancelFlow', event: 'click' }]
    expect(undeclared(found, emits)).toEqual(['a.vue: <CancelFlow> @close'])
  })

  it('name only declared events, everywhere a packaged component is rendered', () => {
    const all = listeners()
    expect(all.length).toBeGreaterThan(30)
    expect(undeclared(all, emits)).toEqual([])
  })
})
