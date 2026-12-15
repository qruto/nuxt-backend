import { beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, ref } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { flushPromises } from '@vue/test-utils'
import { makeFunctionReference } from 'convex/server'
import { backendError } from '#hub/errors'
import { createBackendMock } from 'nuxt-backend/test-utils'
import EmailUnsubscribe from '../../src/runtime/email/components/EmailUnsubscribe.vue'
import ProfileSettings from '../../src/runtime/auth/components/account/ProfileSettings.vue'
import type { EmailLinkView, EmailTopicPreference } from '../../src/convex/email/preferences/index'
import type { NotificationKindChoice } from 'nuxt-backend/email'
import { useEmailLink, type UseEmailLinkReturn } from '../../src/runtime/email/composables/use-email-link'
import { useEmailPreferences } from '../../src/runtime/email/composables/use-email-preferences'
import { watchPresence } from '../../src/runtime/email/utils/email-presence'
import { registerComponents } from '../helpers/register-components'

await registerComponents('ProfileSettings')

// The preference center on the backend mock, the way an app tests it: the
// profile's Email section lists the topics and changes them, the
// unsubscribe page asks before it acts, and the presence watch reports the
// time zone once.

const topics = ref<EmailTopicPreference[]>([])
let backend: ReturnType<typeof createBackendMock>

beforeEach(() => {
  topics.value = [
    { key: 'productNews', name: 'Product news', description: 'Monthly.', subscribed: false, pending: false },
    { key: 'stripTips', name: 'Strip tips', description: 'Ideas.', subscribed: true, pending: false },
  ]
  backend = createBackendMock({ user: { name: 'Ada' } })
  backend.stub('backend:getEmailPreferences', () => topics.value)
  backend.stub('backend:setEmailTopic', ({ topic, subscribed }: { topic: string, subscribed: boolean }) => {
    const pending = topic === 'productNews' && subscribed
    topics.value = topics.value.map(entry => entry.key === topic ? { ...entry, subscribed: subscribed && !pending, pending } : entry)
    return { state: pending ? 'pending' : subscribed ? 'subscribed' : 'unsubscribed' }
  })
  backend.stub('backend:unsubscribeAllTopics', () => {
    topics.value = topics.value.map(entry => ({ ...entry, subscribed: false, pending: false }))
    return null
  })
})

describe('useEmailPreferences', () => {
  it('reads the topics and sets one', async () => {
    let state: ReturnType<typeof useEmailPreferences> | undefined
    await mountSuspended(defineComponent({
      setup() {
        state = useEmailPreferences()
        return () => h('div')
      },
    }))
    await flushPromises()
    expect(state!.topics.value.map(topic => [topic.key, topic.subscribed])).toEqual([['productNews', false], ['stripTips', true]])
    await state!.set('productNews', true)
    await flushPromises()
    expect(state!.topics.value[0]).toMatchObject({ subscribed: false, pending: true })
  })
})

describe('the profile\'s Email section', () => {
  it('lists each topic as a labelled checkbox, notes a pending confirmation, and leaves every topic', async () => {
    const profile = await mountSuspended(ProfileSettings)
    await flushPromises()
    const section = profile.get('[data-profile="section-preferences"]')
    expect(section.findAll('[data-preferences="topic-label"]').map(label => label.text())).toEqual(['Product news', 'Strip tips'])
    await section.findAll('input[data-preferences="topic-input"]')[0]!.setValue(true)
    await flushPromises()
    expect(profile.get('[data-preferences="pending"]').text()).toBe('Check your inbox to confirm.')
    await profile.get('[data-preferences="unsubscribe-all"]').trigger('click')
    await flushPromises()
    expect(profile.get('[data-preferences="status"]').text()).toBe('You will get no more of these emails.')
    expect(topics.value.every(topic => !topic.subscribed && !topic.pending)).toBe(true)
  })
})

describe('a refused preference', () => {
  it('puts its box back as it is stored', async () => {
    backend.fail('backend:setEmailTopic', new Error('Server unreachable'))
    const profile = await mountSuspended(ProfileSettings)
    await flushPromises()
    const box = profile.findAll<HTMLInputElement>('input[data-preferences="topic-input"]')[1]!
    await box.setValue(false)
    await flushPromises()
    expect(backend.callsTo('backend:setEmailTopic')).toEqual([{ topic: 'stripTips', subscribed: false }])
    expect(box.element.checked).toBe(true)
    expect(profile.find('[data-profile="section-preferences"] [role="alert"]').exists()).toBe(true)
  })
})

describe('the notification channels', () => {
  const channels = ref<NotificationKindChoice[]>([])

  beforeEach(() => {
    channels.value = [
      { type: 'auth.passkey_added', channels: [{ channel: 'app', enabled: true }, { channel: 'email', enabled: true }] },
      { type: 'billing.credits_low', channels: [{ channel: 'app', enabled: true }] },
    ]
    backend.stub('backend:getNotificationChannels', () => channels.value)
    backend.stub('backend:setNotificationChannel', ({ type, channel, enabled }: { type: string, channel: string, enabled: boolean }) => {
      channels.value = channels.value.map(kind => kind.type === type ? { ...kind, channels: kind.channels.map(choice => choice.channel === channel ? { ...choice, enabled } : choice) } : kind)
      return null
    })
  })

  it('reads each kind\'s channels, and turns one off through set', async () => {
    let state: ReturnType<typeof useEmailPreferences> | undefined
    await mountSuspended(defineComponent({
      setup() {
        state = useEmailPreferences()
        return () => h('div')
      },
    }))
    await flushPromises()
    expect(state!.channels.value.map(kind => kind.type)).toEqual(['auth.passkey_added', 'billing.credits_low'])
    await state!.set({ kind: 'auth.passkey_added', channel: 'email' }, false)
    await flushPromises()
    expect(state!.channels.value[0]!.channels).toEqual([{ channel: 'app', enabled: true }, { channel: 'email', enabled: false }])
  })

  it('lists each kind by its words with a labelled checkbox per channel it allows, and saves a change', async () => {
    const profile = await mountSuspended(ProfileSettings)
    await flushPromises()
    const kinds = profile.findAll('[data-preferences="kind"]')
    expect(kinds.map(kind => kind.get('[data-preferences="kind-name"]').text())).toEqual(['A passkey was added', 'Running low on credits'])
    expect(kinds[0]!.findAll('[data-preferences="channel"]').map(label => label.text())).toEqual(['In the app', 'By email'])
    // A billing kind stays in the app: no email or push box.
    expect(kinds[1]!.findAll('[data-preferences="channel"]').map(label => label.attributes('data-channel'))).toEqual(['app'])
    await kinds[0]!.findAll('input[data-preferences="channel-input"]')[1]!.setValue(false)
    await flushPromises()
    expect(channels.value[0]!.channels[1]).toEqual({ channel: 'email', enabled: false })
    expect(profile.get('[data-preferences="status"]').text()).toBe('Saved.')
  })
})

describe('the unsubscribe page', () => {
  it('names the topic, changes nothing on opening, and leaves it on one press', async () => {
    const view = ref<EmailLinkView | null>({ kind: 'unsubscribe', topic: { key: 'stripTips', name: 'Strip tips', description: 'Ideas.' }, subscribed: true })
    const leave = vi.fn(() => true)
    backend.stub('backend:getEmailLink', () => view.value)
    backend.stub('backend:unsubscribeByLink', leave)
    const page = await mountSuspended(EmailUnsubscribe, { props: { link: { token: '1.k1.stripTips.sig' } } })
    await flushPromises()
    expect(page.get('[data-unsubscribe="message"]').text()).toBe('You get this email because you joined Strip tips. Leave it with one press.')
    expect(leave).not.toHaveBeenCalled()
    await page.get('[data-unsubscribe="leave"]').trigger('click')
    await flushPromises()
    expect(leave).toHaveBeenCalledWith({ token: '1.k1.stripTips.sig', all: false })
    expect(page.get('[data-unsubscribe="message"]').text()).toBe('You are unsubscribed from Strip tips.')
  })

  it('says a link that does not work, and a link without a code', async () => {
    backend.stub('backend:getEmailLink', () => null)
    const broken = await mountSuspended(EmailUnsubscribe, { props: { link: { token: 'forged' } } })
    await flushPromises()
    expect(broken.get('[data-unsubscribe="message"]').text()).toBe('This link does not work. Open the link in the email again.')
    const empty = await mountSuspended(EmailUnsubscribe, { props: { link: {} } })
    expect(empty.get('[data-unsubscribe="message"]').text()).toBe('This link has no code. Open the link in the email again.')
  })

  it('links a dead link, and one with nothing left to confirm, to the profile, where the topics are', async () => {
    backend.stub('backend:getEmailLink', () => null)
    const manage = (page: { find: (selector: string) => { exists: () => boolean, text: () => string, attributes: (name: string) => string | undefined } }) => {
      const link = page.find('[data-unsubscribe="manage"]')
      return link.exists() ? [link.text(), link.attributes('href')] : null
    }
    const broken = await mountSuspended(EmailUnsubscribe, { props: { link: { token: 'forged' }, manageTo: '/account' } })
    await flushPromises()
    expect(manage(broken)).toEqual(['Manage your emails', '/account'])
    expect(manage(await mountSuspended(EmailUnsubscribe, { props: { link: {}, manageTo: '/account' } }))).toEqual(['Manage your emails', '/account'])
    // An app without the profile page has nowhere to send them.
    expect(manage(await mountSuspended(EmailUnsubscribe, { props: { link: {} } }))).toBeNull()

    backend.stub('backend:getEmailLink', () => ({ kind: 'confirm', topic: { key: 'productNews', name: 'Product news', description: 'Monthly.' }, subscribed: false }))
    backend.stub('backend:confirmEmailTopic', () => 'nothing')
    const lapsed = await mountSuspended(EmailUnsubscribe, { props: { link: { confirm: 'c1.k1.productNews.x.sig' }, manageTo: '/account' } })
    await flushPromises()
    expect(manage(lapsed)).toBeNull()
    await lapsed.get('[data-unsubscribe="confirm"]').trigger('click')
    await flushPromises()
    expect(manage(lapsed)).toEqual(['Manage your emails', '/account'])
  })

  it('confirms a double opt-in once', async () => {
    backend.stub('backend:getEmailLink', () => ({ kind: 'confirm', topic: { key: 'productNews', name: 'Product news', description: 'Monthly.' }, subscribed: false }))
    backend.stub('backend:confirmEmailTopic', () => 'confirmed')
    const page = await mountSuspended(EmailUnsubscribe, { props: { link: { confirm: 'c1.k1.productNews.x.sig' } } })
    await flushPromises()
    await page.get('[data-unsubscribe="confirm"]').trigger('click')
    await flushPromises()
    expect(page.get('[data-unsubscribe="message"]').text()).toBe('You are subscribed to Product news.')
  })
})

describe('useEmailLink', () => {
  const VIEW: EmailLinkView = { kind: 'unsubscribe', topic: { key: 'stripTips', name: 'Strip tips', description: 'Ideas.' }, subscribed: true }

  /** The composable as an app's own page calls it. */
  async function withLink(...args: Parameters<typeof useEmailLink>): Promise<UseEmailLinkReturn> {
    let link: UseEmailLinkReturn
    await mountSuspended(defineComponent({
      setup() {
        link = useEmailLink(...args)
        return () => null
      },
    }))
    await flushPromises()
    return link!
  }

  it('reads what the link names, and says nothing is loading once it has', async () => {
    backend.stub('backend:getEmailLink', () => VIEW)
    const page = await withLink({ token: '1.k1.stripTips.sig' })
    expect(page.state.value).toBe('ready')
    expect(page.isLoading.value).toBe(false)
    expect(page.isPending.value).toBe(false)
    expect(page.topicName.value).toBe('Strip tips')
    expect(page.error.value).toBeNull()
  })

  it('reports a failed action as `{ code, data, message }`, which the page words through its labels', async () => {
    backend.stub('backend:getEmailLink', () => VIEW)
    backend.fail('backend:unsubscribeByLink', backendError('rate_limited'))
    const page = await withLink({ token: '1.k1.stripTips.sig' })
    await page.leave()
    await flushPromises()
    expect(page.state.value).toBe('error')
    expect(page.error.value).toMatchObject({ code: 'rate_limited' })
    expect(page.labels.errorMessage(page.error.value)).toBe(backendError('rate_limited').message)

    const rendered = await mountSuspended(EmailUnsubscribe, { props: { link: { token: '1.k1.stripTips.sig' } } })
    await flushPromises()
    await rendered.get('[data-unsubscribe="leave"]').trigger('click')
    await flushPromises()
    expect(rendered.get('[data-unsubscribe="error"]').text()).toBe(page.labels.errorMessage(page.error.value))
  })

  it('takes its words and its functions from the options', async () => {
    backend.stub('partners:getEmailLink', () => VIEW)
    const page = await withLink({ token: '1.k1.stripTips.sig' }, {
      labels: { unsubscribe: { doneAll: 'All gone.' } },
      api: { getEmailLink: makeFunctionReference<'query'>('partners:getEmailLink') } as never,
    })
    expect(page.state.value).toBe('ready')
    expect(page.labels.t('unsubscribe.doneAll')).toBe('All gone.')
  })
})

describe('the presence watch', () => {
  it('records the browser\'s time zone once a day per tab, signed in', async () => {
    sessionStorage.clear()
    const recorded = vi.fn(() => null)
    backend.stub('backend:recordTimeZone', recorded)
    await mountSuspended(defineComponent({
      setup() {
        watchPresence()
        watchPresence()
        return () => h('div')
      },
    }))
    await flushPromises()
    expect(recorded).toHaveBeenCalledTimes(1)
    expect(recorded).toHaveBeenCalledWith({ timeZone: expect.any(String) })
  })
})
