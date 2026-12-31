import { afterEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, inject, provide } from 'vue'
import { enableAutoUnmount, flushPromises } from '@vue/test-utils'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { mockBackend } from 'nuxt-backend/test-utils'
import { BackendApiKey } from '../../src/runtime/core/utils/namespace'
import { registerComponents } from '../helpers/register-components'

await registerComponents('ReferralCard')
const { default: ReferralCard } = await import('../../src/runtime/billing/components/ReferralCard.vue')

// <ReferralCard> over the backend mock: the person's link, and their choice
// to carry the code on the pages they share.

enableAutoUnmount(afterEach)
afterEach(() => {
  mockBackend().reset()
  vi.unstubAllGlobals()
})

const program = { referred: { kind: 'trial', days: 14 }, referrer: { kind: 'months', months: 1 }, holdDays: 30, caps: { perReferrer: null, perMonth: null } }

describe('<ReferralCard>', () => {
  it('renders nothing in an app without a referral program', async () => {
    mockBackend({ user: {} })
    const App = defineComponent({
      setup() {
        const api = inject(BackendApiKey, {}) as object
        provide(BackendApiKey, new Proxy(api, { get: (target, name, receiver) => (name === 'referrals' ? undefined : Reflect.get(target, name, receiver)) }) as never)
        return () => h(ReferralCard)
      },
    })
    const app = await mountSuspended(App)
    await flushPromises()
    expect(app.find('[data-referral]').exists()).toBe(false)
  })

  it('says so when the browser refuses to copy the link, and takes it back once it copies', async () => {
    const backend = mockBackend({ user: {} })
    backend.stub('backend:ensureReferralCode', () => ({ code: 'ADA123', sharePages: true, program }))
    backend.stub('backend:getReferrals', () => ({ claimed: 0, held: 0, rewarded: 0, referrals: [] }))
    const writeText = vi.fn(async (_text: string) => {}).mockRejectedValueOnce(new DOMException('denied', 'NotAllowedError'))
    vi.stubGlobal('navigator', Object.create(navigator, { clipboard: { value: { writeText } } }))
    const card = await mountSuspended(ReferralCard)
    await flushPromises()
    await card.find('[data-referral="copy"]').trigger('click')
    await flushPromises()
    const alert = card.find('[role="alert"]')
    expect(alert.text()).toBe('Your browser didn\'t copy the link. Select it above and copy it.')
    expect(card.find('[data-referral="root"]').attributes('data-state')).toBe('ready')
    expect(card.emitted('copied')).toBeUndefined()

    await card.find('[data-referral="copy"]').trigger('click')
    await flushPromises()
    expect(card.find('[role="alert"]').exists()).toBe(false)
    expect(card.find('[data-referral="copy"]').text()).toBe('Copied')
    expect(card.emitted('copied')).toHaveLength(1)
  })

  it.each([
    ['both sides', program, 'you both get a reward', 'says you earn a reward'],
    ['the friend alone', { ...program, referrer: null }, 'they get a reward', 'links to your invitation link.'],
    ['the sharer alone', { ...program, referred: null }, 'you get a reward', 'says you earn a reward'],
    ['nobody', { ...program, referred: null, referrer: null }, 'see how many friends join', 'links to your invitation link.'],
  ])('promises a reward to %s, as the program does', async (_who, rewards, intro, note) => {
    const backend = mockBackend({ user: {} })
    backend.stub('backend:ensureReferralCode', () => ({ code: 'ADA123', sharePages: true, program: rewards }))
    backend.stub('backend:getReferrals', () => ({ claimed: 0, held: 0, rewarded: 0, referrals: [] }))
    const card = await mountSuspended(ReferralCard)
    await flushPromises()
    expect(card.find('[data-referral="intro"]').text()).toContain(intro)
    expect(card.find('[data-referral="sharing-note"]').text()).toContain(note)
  })

  it('keeps the link on screen when the share-pages choice is refused, and puts the box back', async () => {
    const backend = mockBackend({ user: {} })
    backend.stub('backend:ensureReferralCode', () => ({ code: 'ADA123', sharePages: true, program }))
    backend.stub('backend:getReferrals', () => ({ claimed: 0, held: 0, rewarded: 0, referrals: [] }))
    backend.fail('backend:setReferralSharing', new Error('Provider unreachable'))
    const card = await mountSuspended(ReferralCard)
    await flushPromises()
    expect(card.find('[data-referral="root"]').attributes('data-state')).toBe('ready')

    const box = card.find<HTMLInputElement>('[data-referral="sharing-input"]')
    await box.setValue(false)
    await flushPromises()
    expect(backend.callsTo('backend:setReferralSharing')).toEqual([{ share: false }])
    expect(card.find('[data-referral="root"]').attributes('data-state')).toBe('ready')
    expect(card.find<HTMLInputElement>('[data-referral="link"]').element.value).toContain('ADA123')
    expect(box.element.checked).toBe(true)
    expect(card.find('[data-referral="sharing-error"]').attributes('role')).toBe('alert')
    expect(card.emitted('error')).toHaveLength(1)
  })
})
