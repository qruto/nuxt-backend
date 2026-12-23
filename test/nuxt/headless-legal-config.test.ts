import { describe, expect, it, vi } from 'vitest'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { defineComponent, h, ref } from 'vue'
import { useLegalContactPoints, useLegalDetail, useLegalModeration } from '../../src/runtime/shell/composables/use-legal'

// The legal composables that read only `appConfig.backend.legal`: nothing
// to load and nothing that fails, so each returns its value, following the
// config and its arguments.

const { appConfig } = vi.hoisted(() => ({ appConfig: { backend: {} as Record<string, unknown> } }))
mockNuxtImport('useAppConfig', () => () => appConfig)

async function setup<T>(use: () => T): Promise<T> {
  let value!: T
  await mountSuspended(defineComponent({
    setup() {
      value = use()
      return () => h('p')
    },
  }))
  return value
}

describe('the legal composables over the app config', () => {
  it('useLegalDetail: the detail as text and link, following its field', async () => {
    appConfig.backend = { legal: { contact: 'privacy@panels.example', phone: '+353 1 234 5678' } }
    const field = ref<'contact' | 'phone'>('contact')
    const detail = await setup(() => useLegalDetail(field))
    expect(detail.value).toMatchObject({ text: 'privacy@panels.example', href: 'mailto:privacy@panels.example', external: false })
    field.value = 'phone'
    expect(detail.value.href).toBe('tel:+35312345678')
  })

  it('useLegalContactPoints: the points the app names, less the ones left out', async () => {
    appConfig.backend = { legal: { contact: 'hello@panels.example', contactPoints: { authorities: 'https://panels.example/authorities', languages: ['en'] } } }
    const all = await setup(() => useLegalContactPoints())
    expect(all.points.value.map(point => point.key)).toEqual(['authorities', 'users'])
    expect(all.languages.value).toEqual(['English'])
    const some = await setup(() => useLegalContactPoints({ except: ['users'] }))
    expect(some.points.value.map(point => point.key)).toEqual(['authorities'])
  })

  it('useLegalModeration: the tools named with what they check', async () => {
    appConfig.backend = { legal: { moderation: [{ name: 'Filter', checks: 'Images', decides: true }, { name: '', checks: 'nothing' }] } }
    const { tools } = await setup(() => useLegalModeration())
    expect(tools.value).toEqual([{ key: 'tool:0', name: 'Filter', checks: 'Images', decides: true }])
  })
})
