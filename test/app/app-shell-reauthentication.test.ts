import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { flushPromises } from '@vue/test-utils'
import { defineAsyncComponent, defineComponent, h, nextTick, ref } from 'vue'
import { backendError, getBackendError } from '#hub/errors'
import { createBackendMock } from 'nuxt-backend/test-utils'
import { useReauthentication } from '../../src/runtime/auth/composables/use-reauthentication'
import ReauthenticateDialog from '../../src/runtime/auth/components/ReauthenticateDialog.vue'
import SecuritySettings from '../../src/runtime/auth/components/account/SecuritySettings.vue'
import AdminUsers from '../../src/runtime/auth/components/admin/AdminUsers.vue'
import AppShell from '../../src/runtime/shell/components/AppShell.vue'
import { registerComponents } from '../helpers/register-components'

// "Confirm it's you" with nothing to wire up: <AppShell> brings the dialog
// the first time an action needs it, and a page never shows two, whether the
// app mounts its own, or the page is a packaged one that carries its own
// (the security page, the admin console).

await registerComponents('AppShell', 'SecuritySettings', 'AdminUsers', 'ReauthenticateDialog')

type Mounted = Awaited<ReturnType<typeof mountSuspended>>
let shell: Mounted | undefined

beforeEach(() => {
  createBackendMock({ user: { role: 'admin' }, queries: { 'backend:listUsers': { page: [], isDone: true, continueCursor: '' } } })
})
afterEach(() => {
  shell?.unmount()
  shell = undefined
})

const refusal = () => backendError('reauthentication_required')
/** A sensitive action the server refuses until the person signed in again. */
const sensitive = () => vi.fn<() => Promise<string>>().mockRejectedValueOnce(refusal()).mockResolvedValue('removed')

/** A page of the app's with a button that runs `action`, and what it carries beside it. */
function page(action: () => Promise<string>, beside: () => unknown = () => null) {
  const outcome = ref<unknown>()
  const component = defineComponent({
    setup() {
      const { withReauthentication } = useReauthentication()
      const run = () => withReauthentication(action).then(value => (outcome.value = value), error => (outcome.value = error))
      return () => [h('button', { id: 'opener', type: 'button', onClick: run }, 'Remove'), beside()]
    },
  })
  return { component, outcome }
}

async function open(component: ReturnType<typeof page>['component']): Promise<Mounted> {
  shell = await mountSuspended(AppShell, { attachTo: document.body, slots: { default: () => h(component) } })
  await flushPromises()
  const opener = shell.get('#opener')
  ;(opener.element as HTMLElement).focus()
  await opener.trigger('click')
  return shell
}
const dialogs = () => shell!.findAll('dialog[data-reauthenticate="dialog"]')
/** The dialog, once its code has loaded. */
const opened = () => vi.waitFor(async () => {
  await flushPromises()
  expect(dialogs()).toHaveLength(1)
})
/** No second dialog comes, however long its code takes to load. */
async function settled() {
  for (let turn = 0; turn < 10; turn++) {
    await new Promise(resolve => setTimeout(resolve, 0))
    await flushPromises()
  }
}

describe('<AppShell> and a sensitive action', () => {
  it('brings the dialog when one is needed, runs the action again, and takes the dialog away', async () => {
    const action = sensitive()
    const { component, outcome } = page(action)
    shell = await mountSuspended(AppShell, { slots: { default: () => h(component) } })
    await flushPromises()
    expect(shell.findComponent(ReauthenticateDialog).exists(), 'nothing is mounted until an action asks').toBe(false)
    shell.unmount()

    await open(component)
    await opened()
    await vi.waitFor(() => expect(document.activeElement).toBe(shell!.get('[data-reauthenticate="step-choose"] button').element))
    await shell!.get('[data-reauthenticate="send-code"]').trigger('click')
    await flushPromises()
    await shell!.get('[data-reauthenticate="input-otp"]').setValue('123456')
    await shell!.get('[data-reauthenticate="step-verify-code"]').trigger('submit')
    await vi.waitFor(() => expect(outcome.value).toBe('removed'))
    expect(action).toHaveBeenCalledTimes(2)
    await settled()
    expect(dialogs()).toHaveLength(0)
    expect(shell!.findComponent(ReauthenticateDialog).exists()).toBe(false)
    expect(document.activeElement).toBe(shell!.get('#opener').element)
  })

  it('opens again for the next action, after the first was cancelled', async () => {
    const { component, outcome } = page(vi.fn(async () => {
      throw refusal()
    }))
    await open(component)
    await opened()
    await shell!.get('[data-reauthenticate="cancel"]').trigger('click')
    await settled()
    expect(getBackendError(outcome.value)?.code).toBe('reauthentication_required')
    expect(dialogs()).toHaveLength(0)
    expect(document.activeElement, 'focus goes back to the button').toBe(shell!.get('#opener').element)

    await shell!.get('#opener').trigger('click')
    await opened()
  })

  it('leaves it to the app\'s own dialog: one opens, the app\'s', async () => {
    const title = 'Is this really you?'
    const { component } = page(sensitive(), () => h(ReauthenticateDialog, { labels: { title } }))
    await open(component)
    await opened()
    await settled()
    expect(dialogs()).toHaveLength(1)
    expect(shell!.findAllComponents(ReauthenticateDialog)).toHaveLength(1)
    expect(shell!.get('[data-reauthenticate="title"]').text()).toBe(title)
  })

  it('leaves it to a component that asks the person itself (`prompt: true`)', async () => {
    const own = defineComponent({
      setup() {
        const { isRequired } = useReauthentication({ prompt: true })
        return () => (isRequired.value ? h('p', { id: 'own-prompt' }, 'Sign in again') : null)
      },
    })
    const { component } = page(sensitive(), () => h(own))
    await open(component)
    await settled()
    expect(shell!.find('#own-prompt').exists()).toBe(true)
    expect(dialogs()).toHaveLength(0)
  })

  it.each([['the security page', SecuritySettings], ['the admin console\'s accounts', AdminUsers]] as const)('shows one dialog on %s, which carries its own', async (_name, carried) => {
    const { component } = page(sensitive(), () => h(carried as never))
    await open(component)
    await opened()
    await settled()
    expect(dialogs()).toHaveLength(1)
    expect(shell!.findAllComponents(ReauthenticateDialog)).toHaveLength(1)
  })

  it('shows one dialog when a page mounts its own while the shell\'s is still loading', async () => {
    const late = ref(false)
    let load!: () => void
    const loading = new Promise<void>(resolve => (load = resolve))
    const slow = defineAsyncComponent(async () => {
      await loading
      return ReauthenticateDialog
    })
    const { component } = page(sensitive(), () => (late.value ? h(ReauthenticateDialog) : null))
    shell = await mountSuspended(AppShell, { attachTo: document.body, slots: { default: () => h(component) }, global: { components: { LazyReauthenticateDialog: slow } } })
    await shell.get('#opener').trigger('click')
    await nextTick()
    late.value = true
    await opened()
    load()
    await settled()
    expect(shell.findAllComponents(ReauthenticateDialog)).toHaveLength(2)
    expect(dialogs()).toHaveLength(1)
  })

  it('refuses the action, rather than leave it waiting, when the dialog\'s code cannot load', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const broken = defineAsyncComponent(() => Promise.reject(new Error('Failed to fetch dynamically imported module')))
    const { component, outcome } = page(sensitive())
    shell = await mountSuspended(AppShell, { slots: { default: () => h(component) }, global: { components: { LazyReauthenticateDialog: broken }, config: { errorHandler: () => {} } } })
    await shell.get('#opener').trigger('click')
    await vi.waitFor(() => expect(getBackendError(outcome.value)?.code).toBe('reauthentication_required'))
    warn.mockRestore()
    error.mockRestore()
  })

  it('refuses what waits when the person leaves the app\'s layout', async () => {
    const { component, outcome } = page(sensitive())
    await open(component)
    await opened()
    shell!.unmount()
    await vi.waitFor(() => expect(getBackendError(outcome.value)?.code).toBe('reauthentication_required'))
    shell = undefined
  })
})
