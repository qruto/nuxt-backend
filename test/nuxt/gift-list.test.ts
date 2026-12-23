import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, defineComponent, h, ref } from 'vue'
import { enableAutoUnmount, flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { ConvexError } from 'convex/values'
import { inRuntimeLocale } from '../helpers/runtime-locale'

// <GiftList>, the gifts page's body, over a stand-in for useGifts: what a
// person received, to claim into a workspace they manage, and what they
// sent, with what they can still do until it is claimed: resend, readdress,
// redate, and cancel behind a recent sign-in. Every action reports in words:
// a polite status for an outcome, an alert for a refusal, and a busy button
// keeps focus.

const received = ref<Array<Record<string, unknown>>>([])
const sent = ref<Array<Record<string, unknown>>>([])
const loading = ref(false)
const managed = ref<Array<{ id: string, name: string, slug: string, createdAt: number }>>([])
const gifts = {
  received: computed(() => received.value),
  unclaimed: computed(() => received.value.filter(gift => gift.status === 'paid')),
  sent: computed(() => sent.value),
  isLoading: computed(() => loading.value),
  isPending: computed(() => false),
  error: computed(() => null),
  claim: vi.fn(async (_id: string, _options?: unknown) => true),
  resend: vi.fn(async (_id: string) => {}),
  changeRecipient: vi.fn(async (_id: string, _email: string) => {}),
  reschedule: vi.fn(async (_id: string, _at: unknown) => {}),
  cancel: vi.fn(async (_id: string) => {}),
}
const withReauthentication = vi.fn(async <T>(action: () => Promise<T>) => action())

vi.mock('../../src/runtime/billing/composables/use-gifts', () => ({ useGifts: () => gifts }))
// Which workspaces those are, read over the backend mock: test/app/managed-workspaces.test.ts.
vi.mock('../../src/runtime/auth/utils/managed-workspaces', () => ({ useManagedWorkspaces: (wanted: () => boolean) => computed(() => wanted() ? managed.value : []) }))
vi.mock('../../src/runtime/billing/composables/use-pricing', () => ({
  usePricing: () => ({
    plans: computed(() => [{ key: 'pro', name: 'Pro' }]),
    packs: computed(() => [{ key: 'credits500', name: '500 credits' }]),
  }),
}))
vi.mock('../../src/runtime/auth/composables/use-reauthentication', () => ({ useReauthentication: () => ({ withReauthentication }) }))

const { default: GiftList } = await import('../../src/runtime/billing/components/GiftList.vue')
const { useGiftList } = await import('../../src/runtime/billing/composables/use-gift-list')
type GiftList = ReturnType<typeof useGiftList>

/** useGiftList itself, mounted in a probe. */
function giftList(): GiftList {
  let list!: GiftList
  mount(defineComponent({
    setup() {
      list = useGiftList()
      return () => h('div')
    },
  }))
  return list
}

const waiting = { id: 'in-1', purchaserName: 'Grace', pack: 'credits500', productIds: ['p'], message: 'Enjoy!', status: 'paid', createdAt: 1, deliveredAt: Date.parse('2027-02-01T12:00:00Z') }
const scheduled = { id: 'out-1', item: 'credits500', recipientEmail: 'friend@example.com', status: 'scheduled', createdAt: 1, deliverAt: Date.parse('2027-03-14T09:00:00Z') }
const delivered = { id: 'out-2', item: 'pro', plan: 'pro', months: 3, recipientEmail: 'pal@example.com', status: 'delivered', createdAt: 1, deliveredAt: Date.parse('2027-02-02T09:00:00Z') }
const claimed = { id: 'out-3', item: 'credits500', recipientEmail: 'done@example.com', status: 'claimed', createdAt: 1, claimedAt: Date.parse('2027-02-03T09:00:00Z') }

enableAutoUnmount(afterEach)
/** Press a gift's Cancel, then the button of the question it asks. */
async function cancelGift(wrapper: VueWrapper, answer: 'accept' | 'cancel' = 'accept'): Promise<void> {
  await wrapper.find('[data-gift="entry-cancel"]').trigger('click')
  await wrapper.find(`[data-confirm="${answer}"]`).trigger('click')
  await flushPromises()
}

beforeEach(() => {
  received.value = []
  sent.value = []
  loading.value = false
  managed.value = []
  for (const action of [gifts.claim, gifts.resend, gifts.changeRecipient, gifts.reschedule, gifts.cancel, withReauthentication]) action.mockClear()
})

describe('<GiftList>', () => {
  it('says so when there is nothing on either side', () => {
    const wrapper = mount(GiftList)
    expect(wrapper.attributes('data-state')).toBe('empty')
    expect(wrapper.findAll('[data-gift="empty"]').map(empty => empty.text())).toEqual(['No gifts for you yet.', 'You have not sent a gift yet.'])
  })

  it('is busy and says it is loading while the lists load', () => {
    loading.value = true
    const wrapper = mount(GiftList)
    expect(wrapper.attributes('aria-busy')).toBe('true')
    expect(wrapper.find('[data-gift="loading"]').attributes('role')).toBe('status')
  })

  it('shows a received gift by what it is, who sent it and what they wrote, and claims it into the personal workspace', async () => {
    received.value = [waiting]
    const wrapper = mount(GiftList)
    const entry = wrapper.find('[data-gift="entry"]')
    expect(entry.attributes('role')).toBe('group')
    expect(entry.text()).toContain('500 credits')
    expect(entry.text()).toContain('From Grace')
    expect(entry.text()).toContain('Enjoy!')
    // A person with one workspace has nothing to choose.
    expect(entry.find('select').exists()).toBe(false)
    await entry.find('[data-gift="entry-claim"]').trigger('click')
    await flushPromises()
    expect(gifts.claim).toHaveBeenCalledWith('in-1', {})
    expect(wrapper.find('[data-gift="status"]').text()).toBe('Gift received. The credits arrive in a moment.')
  })

  it('offers the workspaces a person manages when there is more than one, and claims into the chosen one', async () => {
    received.value = [{ ...waiting, pack: undefined, plan: 'pro', months: 3 }]
    managed.value = [{ id: 'org-a', name: 'Studio', slug: 'a', createdAt: 1 }, { id: 'org-b', name: 'Family', slug: 'b', createdAt: 1 }]
    const wrapper = mount(GiftList)
    expect(wrapper.find('[data-gift="entry-what"]').text()).toBe('3 months of Pro')
    const select = wrapper.find('select')
    expect(wrapper.find('label[data-gift="entry-target"]').text()).toContain('Receive into')
    await select.setValue('org-b')
    await wrapper.find('[data-gift="entry-claim"]').trigger('click')
    await flushPromises()
    expect(gifts.claim).toHaveBeenCalledWith('in-1', { workspaceId: 'org-b' })
    // A plan pass starts at once: no credits to wait for.
    expect(wrapper.find('[data-gift="status"]').text()).toBe('Gift received. Your plan starts now.')
  })

  it('says the last step opened in a new tab when a pack\'s claim opened the provider\'s checkout', async () => {
    received.value = [waiting]
    gifts.claim.mockResolvedValueOnce(false)
    const wrapper = mount(GiftList)
    await wrapper.find('[data-gift="entry-claim"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-gift="status"]').text()).toBe('One last step opened in a new tab. Finish there to receive the gift.')
  })

  it('offers the purchaser only what each state allows', () => {
    sent.value = [scheduled, delivered, claimed]
    const wrapper = mount(GiftList)
    const [first, second, third] = wrapper.findAll('[data-gift="section"]')[1]!.findAll('[data-gift="entry"]')
    const buttons = (entry: typeof first) => entry!.findAll('button').map(button => button.text())
    // Scheduled: change the address or the date, cancel; nothing to resend yet.
    expect(buttons(first)).toEqual(['Change recipient', 'Change the date', 'Cancel and refund'])
    expect(first!.text()).toContain('Arrives')
    // Delivered: resend and cancel, and the address, not the date.
    expect(buttons(second)).toEqual(['Send the notice again', 'Change recipient', 'Cancel and refund'])
    expect(second!.text()).toContain('3 months of Pro')
    // Claimed: nothing, it cannot be taken back.
    expect(buttons(third)).toEqual([])
    expect(wrapper.find('[data-gift="hint"]').text()).toContain('A claimed gift cannot be canceled')
  })

  it('opens a form for a new recipient, saves it, and says it changed', async () => {
    sent.value = [scheduled]
    const wrapper = mount(GiftList, { attachTo: document.body })
    await wrapper.find('[data-gift="entry-recipient"]').trigger('click')
    expect(wrapper.find('[data-gift="entry-recipient"]').attributes('aria-expanded')).toBe('true')
    const input = wrapper.find('[data-gift="entry-form"] input')
    expect(input.attributes('type')).toBe('email')
    await input.setValue('  new@example.com ')
    await wrapper.find('[data-gift="entry-form"]').trigger('submit')
    await flushPromises()
    expect(gifts.changeRecipient).toHaveBeenCalledWith('out-1', 'new@example.com')
    expect(wrapper.find('[data-gift="entry-form"]').exists()).toBe(false)
    expect(wrapper.find('[data-gift="status"]').text()).toBe('The gift now goes to the new address.')
  })

  it('moves the date of a scheduled gift from a date field', async () => {
    sent.value = [scheduled]
    const wrapper = mount(GiftList)
    await wrapper.find('[data-gift="entry-date"]').trigger('click')
    const input = wrapper.find('[data-gift="entry-form"] input')
    expect(input.attributes('type')).toBe('datetime-local')
    await input.setValue('2027-05-01T08:00')
    await wrapper.find('[data-gift="entry-form"]').trigger('submit')
    await flushPromises()
    expect(gifts.reschedule).toHaveBeenCalledWith('out-1', new Date('2027-05-01T08:00'))
  })

  it('resends a delivered gift\'s notice', async () => {
    sent.value = [delivered]
    const wrapper = mount(GiftList)
    await wrapper.find('[data-gift="entry-resend"]').trigger('click')
    await flushPromises()
    expect(gifts.resend).toHaveBeenCalledWith('out-2')
    expect(wrapper.find('[data-gift="status"]').text()).toBe('The notice was sent again.')
  })

  it('asks before it cancels a gift, which refunds it, and does nothing on a no', async () => {
    sent.value = [delivered]
    const wrapper = mount(GiftList)
    await wrapper.find('[data-gift="entry-cancel"]').trigger('click')
    expect(gifts.cancel).not.toHaveBeenCalled()
    expect(wrapper.find('[data-confirm="text"]').text()).toBe('Cancel the gift to pal@example.com (3 months of Pro)? The purchase is refunded in full, and they can no longer receive it.')
    expect(wrapper.findAll('[data-confirm="actions"] button').map(button => button.text())).toEqual(['Keep the gift', 'Cancel and refund'])
    await wrapper.find('[data-confirm="cancel"]').trigger('click')
    await flushPromises()
    expect(gifts.cancel).not.toHaveBeenCalled()
    expect(withReauthentication).not.toHaveBeenCalled()
    expect(wrapper.find('[data-confirm="dialog"]').exists()).toBe(false)
  })

  // The lists follow the answer a moment later, or land before it.
  it.each(['before', 'after'] as const)('puts focus on the outcome when the pressed button goes, its list updated %s the answer', async (when) => {
    received.value = [waiting]
    sent.value = [delivered]
    const answer = async (update: () => void) => {
      if (when === 'before') update()
      else setTimeout(update, 5)
    }
    gifts.claim.mockImplementationOnce(async () => {
      await answer(() => (received.value = [{ ...waiting, status: 'claimed' }]))
      return true
    })
    gifts.cancel.mockImplementationOnce(() => answer(() => (sent.value = [{ ...delivered, status: 'refunded' }])))
    const wrapper = mount(GiftList, { attachTo: document.body })
    const status = wrapper.find<HTMLElement>('[data-gift="status"]').element
    const settled = () => new Promise(resolve => setTimeout(resolve, 20))

    wrapper.find<HTMLElement>('[data-gift="entry-claim"]').element.focus()
    await wrapper.find('[data-gift="entry-claim"]').trigger('click')
    await settled()
    expect(wrapper.find('[data-gift="entry-claim"]').exists()).toBe(false)
    expect(document.activeElement).toBe(status)

    wrapper.find<HTMLElement>('[data-gift="entry-cancel"]').element.focus()
    await cancelGift(wrapper)
    await settled()
    expect(wrapper.find('[data-gift="entry-cancel"]').exists()).toBe(false)
    expect(document.activeElement).toBe(status)
    expect(status.textContent?.trim()).toBe('The gift was canceled and refunded.')
  })

  it('cancels behind a recent sign-in, and says why a cancel was refused', async () => {
    sent.value = [delivered]
    const wrapper = mount(GiftList)
    await cancelGift(wrapper)
    expect(withReauthentication).toHaveBeenCalledOnce()
    expect(gifts.cancel).toHaveBeenCalledWith('out-2')
    expect(wrapper.find('[data-gift="status"]').text()).toBe('The gift was canceled and refunded.')

    gifts.cancel.mockRejectedValueOnce(new ConvexError({ code: 'forbidden', reason: 'gift_claimed' }))
    await cancelGift(wrapper)
    expect(wrapper.find('[data-gift="list-error"]').attributes('role')).toBe('alert')
    expect(wrapper.find('[data-gift="list-error"]').text()).not.toBe('')
  })

  it('resolves how a claim went: claimed, opened in a new tab, or null when refused', async () => {
    received.value = [waiting]
    const list = giftList()
    await expect(list.claim('in-1')).resolves.toBe('claimed')
    expect(list.announcement.value).toBe('Gift received. The credits arrive in a moment.')
    gifts.claim.mockResolvedValueOnce(false)
    await expect(list.claim('in-1')).resolves.toBe('opened')
    expect(list.announcement.value).toBe('One last step opened in a new tab. Finish there to receive the gift.')
    gifts.claim.mockRejectedValueOnce(new ConvexError({ code: 'forbidden', reason: 'gift_claimed' }))
    await expect(list.claim('in-1')).resolves.toBeNull()
    expect(list.announcement.value).toBe('')
    expect(list.error.value).not.toBeNull()
  })

  it('dates the gifts alike on a server and in a browser whose default locales differ', async () => {
    received.value = [waiting]
    sent.value = [scheduled, delivered, claimed]
    const dates = () => {
      const list = giftList()
      return [...list.received.value, ...list.sent.value].map(gift => gift.dateText)
    }
    const server = await inRuntimeLocale('en-US', dates)
    const browser = await inRuntimeLocale('de-DE', dates)
    expect(browser).toEqual(server)
    expect(server[0]).toBe('Feb 1, 2027')
  })

  it('names each button by the gift it acts on', () => {
    sent.value = [delivered]
    const wrapper = mount(GiftList)
    const what = wrapper.find('[data-gift="entry-what"]').attributes('id')!
    for (const button of wrapper.findAll('[data-gift="entry"] button')) expect(button.attributes('aria-describedby')).toContain(what)
  })
})

describe('useGiftList: a reschedule dated like a new gift', () => {
  /** A day as a date input writes it, `days` from today in this runtime's calendar. */
  const dayFrom = (days: number) => {
    const at = new Date(Date.now() + days * 24 * 60 * 60 * 1000)
    return `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')}`
  }

  it('bounds the day from today in the purchaser\'s calendar to a year ahead, as the gift form does', () => {
    const list = giftList()
    expect(list.firstDay.value).toBe(dayFrom(0))
    // A year after the first day, inside the server's 366 days.
    const span = (Date.parse(list.lastDay.value) - Date.parse(list.firstDay.value)) / (24 * 60 * 60 * 1000)
    expect(span).toBe(365)
  })

  it('sends a day picked at 09:00 the purchaser\'s time, and a moment as it is', async () => {
    sent.value = [scheduled]
    const list = giftList()
    const day = dayFrom(30)
    await expect(list.reschedule('out-1', day)).resolves.toBe(true)
    const [year, month, date] = day.split('-').map(Number)
    expect(gifts.reschedule).toHaveBeenLastCalledWith('out-1', new Date(year!, month! - 1, date!, 9))
    await list.reschedule('out-1', '2027-05-01T08:00')
    expect(gifts.reschedule).toHaveBeenLastCalledWith('out-1', new Date('2027-05-01T08:00'))
    const at = new Date('2027-06-01T10:30:00Z')
    await list.reschedule('out-1', at)
    expect(gifts.reschedule).toHaveBeenLastCalledWith('out-1', at)
    expect(list.announcement.value).toBe('The delivery date changed.')
  })
})
