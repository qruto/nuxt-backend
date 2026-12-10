import { beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, nextTick, reactive } from 'vue'
import { BACKEND_APP_CONFIG_KEYS, backendAppConfigDefaults } from '../../src/runtime/config'
import { useBackendConfig } from '../../src/runtime/core/composables/use-backend-config'

// `useBackendConfig()` is `appConfig.backend` over the package's defaults.
// It once listed the keys it carried by hand and dropped two of them
// (`billing.contact`, `monitoring.feedback`); now it walks the defaults, and
// this test walks every key the surface lists, so a key added later cannot
// go missing.

type Sections = Record<string, Record<string, unknown>>
const app = vi.hoisted(() => ({ config: {} as { backend?: Record<string, Record<string, unknown>> } }))
vi.mock('#imports', () => ({ useAppConfig: () => app.config }))

beforeEach(() => {
  app.config = reactive({})
})

const read = () => useBackendConfig() as unknown as Sections
const defaults = backendAppConfigDefaults as unknown as Sections

describe('useBackendConfig', () => {
  it('is the package\'s defaults, section by section, in an app that sets nothing', () => {
    expect(Object.keys(read())).toEqual(Object.keys(defaults))
    expect({ ...read() }).toEqual(defaults)
    app.config.backend = {}
    expect({ ...read() }).toEqual(defaults)
  })

  it('carries every key the app config surface lists, each beside its section\'s defaults', () => {
    // Every section the surface names has defaults, so the walk below reaches it.
    expect([...new Set(BACKEND_APP_CONFIG_KEYS.map(key => key.split('.')[0]!))].sort()).toEqual(Object.keys(defaults).sort())
    for (const path of BACKEND_APP_CONFIG_KEYS) {
      const [section, key] = path.split('.') as [string, string]
      const value = { marks: path }
      app.config = reactive({ backend: { [section]: { [key]: value } } })
      const config = read()
      expect(config[section]![key], path).toEqual(value)
      expect(config[section], path).toEqual({ ...defaults[section], [key]: value })
      for (const other of Object.keys(defaults)) if (other !== section) expect(config[other], `${path}: ${other}`).toEqual(defaults[other])
    }
  })

  it('keeps a default where the app leaves a key undefined or null', () => {
    for (const [section, keys] of Object.entries(defaults)) {
      for (const key of Object.keys(keys)) {
        for (const absent of [undefined, null]) {
          app.config = reactive({ backend: { [section]: { [key]: absent } } })
          expect(read()[section]![key], `${section}.${key}`).toEqual(defaults[section]![key])
        }
      }
    }
  })

  it('follows the app config as it changes, read where it is used', async () => {
    const config = useBackendConfig()
    const name = computed(() => config.brand.name)
    const feedback = computed(() => config.monitoring.feedback)
    const contact = computed(() => config.billing.contact?.href ?? null)
    expect([name.value, feedback.value, contact.value]).toEqual([undefined, false, null])

    app.config.backend = { brand: { name: 'Panels' }, monitoring: { feedback: true }, billing: { contact: { name: 'Enterprise', href: 'mailto:sales@panels.example' } } }
    await nextTick()
    expect([name.value, feedback.value, contact.value]).toEqual(['Panels', true, 'mailto:sales@panels.example'])
    // The rest of the section is still the defaults'.
    expect(config.billing.lowCreditsThreshold).toBe(10)

    app.config.backend.brand!.name = 'Strips'
    await nextTick()
    expect(name.value).toBe('Strips')
  })

  it('is for reading all the way down: a section, a key and a list refuse a change alike', () => {
    app.config = reactive({ backend: { billing: { plans: [{ key: 'pro' }] } } })
    const config = read()
    expect(() => {
      config.billing = { plans: [{ key: 'pro' }] }
    }).toThrow(TypeError)
    expect(() => {
      config.billing!.lowCreditsThreshold = 99
    }).toThrow(TypeError)
    expect(() => {
      (config.billing!.plans as Array<Record<string, unknown>>)[0]!.key = 'team'
    }).toThrow(TypeError)
    expect(() => (config.billing!.plans as unknown[]).push({ key: 'team' })).toThrow(TypeError)
    expect(() => (config.consent!.purposes as unknown[]).push('marketing')).toThrow(TypeError)
    // Nothing changed: not the app's config, not the defaults every request of a server shares.
    expect(read().billing!.lowCreditsThreshold).toBe(10)
    expect(app.config.backend!.billing!.plans).toEqual([{ key: 'pro' }])
    expect(backendAppConfigDefaults.billing.lowCreditsThreshold).toBe(10)
    expect(backendAppConfigDefaults.consent.purposes).toEqual(defaults.consent!.purposes)
    expect(Object.isFrozen(backendAppConfigDefaults.consent.purposes)).toBe(false)
  })

  it('hands back the same section until a key of it changes, however often it is read', () => {
    app.config = reactive({ backend: { brand: { name: 'Panels' } } })
    const first = useBackendConfig()
    expect(first.labels).toBe(first.labels)
    expect(useBackendConfig().labels).toBe(first.labels)
    const brand = first.brand
    expect(useBackendConfig().brand).toBe(brand)

    app.config.backend!.brand!.name = 'Strips'
    expect(first.brand).not.toBe(brand)
    expect(first.brand.name).toBe('Strips')
    // The other sections did not change, so they are the same objects.
    expect(useBackendConfig().labels).toBe(first.labels)
  })
})
