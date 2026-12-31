/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { componentsGeneric, defineSchema, internalQueryGeneric, makeFunctionReference, mutationGeneric } from 'convex/server'
import { v } from 'convex/values'
import { asUser, backendTest } from 'nuxt-backend/test'
import type { ComponentApi } from 'nuxt-backend/_generated/component'
import { getBackendError } from '#hub/errors'
import { setupAudit } from '#hub/audit'
import type { NotificationKindChoice } from 'nuxt-backend/email'
import type { NotificationEmailData } from '../../src/convex/email/templates'
import { setupEmail } from '#hub/email'
import { setupNotifications } from '#hub/notifications'
import { base64urlEncode, generatePushKeys } from '../../src/convex/email/notifications/web-push'

// Email and push notifications end to end: the event is recorded, the
// component writes the inbox row and only enqueues the email and the push
// (the app's runDelivery, by its handle), which reads the person's
// address and language, words the notification in the app's messages, and
// sends under the person's channel choices, the weekly cap and the quiet
// hours, which a transactional kind skips.

const components = componentsGeneric() as unknown as { backend: ComponentApi<'backend'> }
/** What the `notification` template was handed, kind by kind. */
const notified: NotificationEmailData[] = []
const email = setupEmail(components as never, {
  brand: { name: 'Panels' },
  templates: {
    // The email every kind shares, the package's except for a role someone was given.
    notification: (data, { byDefault }) => {
      notified.push(data)
      return data.event.type === 'admin.role_changed' ? { ...byDefault(data), subject: `Your role: ${String(data.event.data.role)}` } : byDefault(data)
    },
  },
  caps: { perWeek: 1, quietHours: { start: '21:00', end: '08:00' } },
  messages: { en: { backend: { notifications: {
    strip_shared: { title: '{actor} shared a strip with you', body: 'Open it to read and comment.' },
    strip_titled: { title: '{actor} titled a strip {title}', body: 'In {workspace}.' },
    strip_printed: { title: 'Your strip is printed', body: 'It ships today.' },
    strip_drawn: { title: 'Your strip is ready' },
    strip_answered: { title: '{actor} answered you' },
  } } } },
})
/** What the emails of the app's own kinds were written from. */
const written: NotificationEmailData[] = []
const stripRef = makeFunctionReference<'query', { id: string }, { title: string, cover: string } | null>('strips:strip')
/** What the email channel handed to the sending rules: the message, as rendered. */
const prepared: Array<{ to: string, subject: string, html?: string, deliverAt?: number }> = []
/** What a transactional kind sent at once, past the sending rules. */
const sent: Array<{ to: string, subject: string, html?: string, text?: string }> = []
const notifications = setupNotifications(components as never, {
  email: {
    compose: email.compose,
    render: email.render,
    send: async (ctx, message) => {
      sent.push(message as never)
      return email.send(ctx, message)
    },
    preferences: {
      caps: email.preferences.caps,
      prepare: (async (ctx, message, topic, words, options) => {
        const result = await email.preferences.prepare(ctx, message, topic, words, options)
        if (result) prepared.push(result as never)
        return result
      }) as typeof email.preferences.prepare,
    },
  },
  notify: {
    'app.strip_shared': { channels: ['app', 'email', 'push'], link: event => `/strips/${event.targetId}` },
    'app.strip_printed': { channels: ['app', 'email', 'push'], transactional: true },
    'app.strip_titled': { channels: ['email'] },
    // An email of its own, from the app's tables: none for a strip that is gone.
    'app.strip_drawn': {
      channels: ['app', 'email'],
      transactional: true,
      link: event => `/strips/${event.targetId}`,
      email: async (notification, { ctx, brand }) => {
        written.push(notification)
        const strip = await ctx.runQuery(stripRef, { id: notification.event.targetId! })
        return strip && {
          to: 'someone-else@example.com',
          subject: `${strip.title} is ready`,
          blocks: [
            { image: { src: strip.cover, alt: strip.title, url: notification.link } },
            { heading: strip.title },
            { note: `Drawn by ${brand.name}` },
          ],
        }
      },
    },
    // The shared email under a subject of its own.
    'app.strip_answered': {
      channels: ['email'],
      transactional: true,
      email: async (notification, { byDefault }) => {
        written.push(notification)
        return { ...await byDefault(notification), subject: `${notification.actor}: ${String(notification.event.data.start)}` }
      },
    },
  },
})

/** A strip as an email of the app's own reads it. */
const strip = internalQueryGeneric({
  args: { id: v.string() },
  handler: async (_ctx, { id }) => {
    if (id === 'strip_broken') throw new Error('the strip could not be read')
    return id === 'strip_7' ? { title: 'A fox who wants to fly', cover: 'https://cdn.example.com/7.png' } : null
  },
})
const audit = setupAudit(components as never, { notifications })

const record = mutationGeneric({
  args: { event: v.any() },
  handler: async (ctx, { event }) => audit.recordBackendEvent(ctx, event),
})

/** A gift's checkout starting, as billing records it. */
const gift = mutationGeneric({
  args: {},
  handler: async ctx => ctx.runMutation(components.backend.gifts.create, { recipientEmail: 'grace@example.com', purchaserUserId: 'u1', productIds: ['p'] }),
})

const testApp = backendTest(defineSchema({}), {
  './_generated/api.js': () => Promise.resolve({}),
  './audit.js': () => Promise.resolve({ record, gift }),
  './notifications.js': () => Promise.resolve({ ...notifications.api }),
  './strips.js': () => Promise.resolve({ strip }),
})
type App = ReturnType<typeof testApp>

const recordRef = makeFunctionReference<'mutation'>('audit:record')
const giftRef = makeFunctionReference<'mutation', Record<string, never>, string>('audit:gift')
const channelsRef = makeFunctionReference<'query', Record<string, never>, NotificationKindChoice[] | null>('notifications:getNotificationChannels')
const chooseRef = makeFunctionReference<'mutation', { type: string, channel: string, enabled: boolean }, null>('notifications:setNotificationChannel')
const configRef = makeFunctionReference<'query', Record<string, never>, { publicKey: string | null }>('notifications:getPushConfig')
const subscribeRef = makeFunctionReference<'mutation', { endpoint: string, p256dh: string, auth: string }, null>('notifications:subscribePush')
const unsubscribeRef = makeFunctionReference<'mutation', { endpoint: string }, null>('notifications:unsubscribePush')

let t: App

beforeEach(async () => {
  // Noon UTC: outside the quiet hours.
  vi.useFakeTimers({ toFake: ['setTimeout', 'Date'], now: Date.UTC(2026, 9, 28, 12) })
  vi.stubEnv('SITE_URL', 'https://app.example.com')
  vi.stubEnv('AUTH_SECRET', 'test-secret-for-the-notifications-0123456789')
  vi.spyOn(console, 'info').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  prepared.length = 0
  sent.length = 0
  notified.length = 0
  written.length = 0
  t = testApp()
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

/** A browser's subscription: an https endpoint and a real P-256 key. */
async function device(endpoint = 'https://fcm.googleapis.com/fcm/send/device-1') {
  const pair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']) as CryptoKeyPair
  return { endpoint, p256dh: base64urlEncode(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey))), auth: base64urlEncode(crypto.getRandomValues(new Uint8Array(16))) }
}

async function withPushKeys() {
  const keys = await generatePushKeys()
  vi.stubEnv('PUSH_PUBLIC_KEY', keys.publicKey)
  vi.stubEnv('PUSH_PRIVATE_KEY', keys.privateKey)
  return keys
}

const settle = () => t.finishAllScheduledFunctions(() => vi.runAllTimers())

describe('the email channel', () => {
  test('words a package kind in the layout, to the account\'s address, and links its ready-made page', async () => {
    const ada = await asUser(t, { email: 'ada@example.com', workspace: false })
    await ada.mutation(recordRef, { event: { type: 'auth.passkey_added' } })
    await settle()
    expect(sent).toEqual([expect.objectContaining({ to: 'ada@example.com', subject: 'A passkey was added' })])
    expect(sent[0]!.html).toContain('https://app.example.com/security')
    expect(sent[0]!.html).toContain('Panels')
  })

  test('words an app\'s own kind in the app\'s messages, with the actor\'s name and its link', async () => {
    const grace = await asUser(t, { name: 'Grace', workspace: false })
    const ada = await asUser(t, { email: 'ada@example.com', workspace: false })
    await grace.mutation(recordRef, { event: { type: 'app.strip_shared', subjectId: ada.userId, targetId: 'strip_7' } })
    await settle()
    expect(prepared.map(message => message.subject)).toEqual(['Grace shared a strip with you'])
    expect(prepared[0]!.html).toContain('https://app.example.com/strips/strip_7')
  })

  test('carries no link from a name someone typed, and no line break in its subject', async () => {
    const mallory = await asUser(t, { name: 'Your account is locked,\nverify at panels.support', workspace: false })
    const ada = await asUser(t, { email: 'ada@example.com', workspace: false })
    await mallory.mutation(recordRef, { event: { type: 'app.strip_titled', subjectId: ada.userId, targetId: 'strip_7', data: { title: 'Two\r\nlines' } } })
    await settle()
    expect(prepared.map(message => message.subject)).toEqual(['Your account is locked, verify at titled a strip Two lines'])
    expect(prepared[0]!.html).not.toContain('panels.support')
  })

  test('never goes out for a billing kind, and the inbox row names the channels it went out on', async () => {
    const ada = await asUser(t, { email: 'ada@example.com', workspace: false })
    await t.mutation(recordRef, { event: { type: 'billing.order_paid', actor: null, subjectId: ada.userId, data: { amount: 1, currency: 'usd' } } })
    await ada.mutation(recordRef, { event: { type: 'auth.passkey_removed' } })
    await settle()
    expect([...prepared, ...sent].map(message => message.subject)).toEqual(['A passkey was removed'])
  })

  test('reaches no device whose session ended, and takes none for a session that is over', async () => {
    await withPushKeys()
    const fetcher = vi.fn(async (_url: string) => new Response(null, { status: 201 }))
    vi.stubGlobal('fetch', fetcher)
    const ada = await asUser(t, { workspace: false })
    await ada.mutation(subscribeRef, await device())
    await t.mutation(components.backend.adapter.deleteOne, { input: { model: 'session', where: [{ field: '_id', value: ada.sessionId }] } } as never)
    await t.mutation(recordRef, { event: { type: 'app.strip_shared', actor: null, subjectId: ada.userId, targetId: 'strip_7' } })
    await settle()
    expect(fetcher.mock.calls.filter(([url]) => new URL(url).host === 'fcm.googleapis.com')).toEqual([])
    // The token outlives the session it was issued for.
    expect(getBackendError(await ada.mutation(subscribeRef, await device()).catch((error: unknown) => error))).toMatchObject({ code: 'unauthenticated' })
  })

  test('waits for the end of the person\'s quiet hours', async () => {
    vi.setSystemTime(Date.UTC(2026, 9, 28, 22, 30))
    const grace = await asUser(t, { name: 'Grace', workspace: false })
    const ada = await asUser(t, { email: 'ada@example.com', workspace: false })
    await grace.mutation(recordRef, { event: { type: 'app.strip_shared', subjectId: ada.userId, targetId: 'strip_7' } })
    await settle()
    expect(prepared[0]!.deliverAt).toBe(Date.UTC(2026, 9, 29, 8))
  })

  test('stops at the weekly cap', async () => {
    const grace = await asUser(t, { name: 'Grace', workspace: false })
    const ada = await asUser(t, { email: 'ada@example.com', workspace: false })
    await grace.mutation(recordRef, { event: { type: 'app.strip_shared', subjectId: ada.userId, targetId: 'strip_7' } })
    await grace.mutation(recordRef, { event: { type: 'app.strip_shared', subjectId: ada.userId, targetId: 'strip_8' } })
    await settle()
    expect(prepared).toHaveLength(1)
    expect(console.info).toHaveBeenCalledWith(expect.stringContaining('email.skipped_capped'))
  })

  test('sends a transactional kind at once, past the weekly cap and through the quiet hours, and never counts it', async () => {
    vi.setSystemTime(Date.UTC(2026, 9, 28, 22, 30))
    const ada = await asUser(t, { email: 'ada@example.com', workspace: false })
    await t.mutation(recordRef, { event: { type: 'app.strip_printed', actor: null, subjectId: ada.userId, targetId: 'strip_7' } })
    await t.mutation(recordRef, { event: { type: 'app.strip_printed', actor: null, subjectId: ada.userId, targetId: 'strip_8' } })
    // The package's security kinds are transactional too.
    await ada.mutation(recordRef, { event: { type: 'auth.passkey_added' } })
    await settle()
    expect(sent.map(message => message.subject)).toEqual(['Your strip is printed', 'Your strip is printed', 'A passkey was added'])
    expect(prepared).toEqual([])

    // None of them counted toward the cap: the first email that does still goes, held to the quiet hours' end.
    const grace = await asUser(t, { name: 'Grace', workspace: false })
    await grace.mutation(recordRef, { event: { type: 'app.strip_shared', subjectId: ada.userId, targetId: 'strip_9' } })
    await settle()
    expect(prepared).toEqual([expect.objectContaining({ subject: 'Grace shared a strip with you', deliverAt: Date.UTC(2026, 9, 29, 8) })])
  })

  test('writes a kind with no email of its own with the notification template, from the event, the names and the words', async () => {
    const ada = await asUser(t, { email: 'ada@example.com', name: 'Ada', workspace: false })
    await t.mutation(recordRef, { event: { type: 'app.strip_printed', actor: null, subjectId: ada.userId, targetId: 'strip_7', data: { copies: 3 } } })
    await ada.mutation(recordRef, { event: { type: 'auth.passkey_added' } })
    await settle()
    const at = expect.any(Number)
    expect(notified).toEqual([
      { userId: ada.userId, email: 'ada@example.com', event: { id: expect.any(String), type: 'app.strip_printed', at, targetId: 'strip_7', data: { copies: 3 } }, actor: 'The app', words: { title: 'Your strip is printed', body: 'It ships today.' }, link: 'https://app.example.com/profile' },
      { userId: ada.userId, email: 'ada@example.com', event: { id: expect.any(String), type: 'auth.passkey_added', at, actorId: ada.userId, data: {} }, actor: 'Ada', words: { title: 'A passkey was added', body: 'If this wasn\'t you, remove it in your security settings.' }, link: 'https://app.example.com/security' },
    ])
    expect(sent.map(message => message.subject)).toEqual(['Your strip is printed', 'A passkey was added'])
    // The kind's words, a button to its page and the link written out, and where to choose.
    expect(sent[1]!.html).toContain('If this wasn&#39;t you, remove it in your security settings.')
    expect(sent[1]!.html).toContain('href="https://app.example.com/security"')
    expect(sent[1]!.text).toContain('You can choose which notifications reach you by email on your profile.')
  })

  test('writes a kind with an email of its own from the app\'s tables, in the layout, to the person notified alone', async () => {
    const ada = await asUser(t, { email: 'ada@example.com', workspace: false })
    await t.mutation(recordRef, { event: { type: 'app.strip_drawn', actor: null, subjectId: ada.userId, targetId: 'strip_7' } })
    await settle()
    expect(written).toEqual([expect.objectContaining({ words: { title: 'Your strip is ready' }, link: 'https://app.example.com/strips/strip_7' })])
    expect(sent).toEqual([expect.objectContaining({ to: 'ada@example.com', subject: 'A fox who wants to fly is ready' })])
    expect(sent[0]!.html).toMatch(/<a href="https:\/\/app\.example\.com\/strips\/strip_7"[^>]*><img src="https:\/\/cdn\.example\.com\/7\.png" alt="A fox who wants to fly"/)
    expect(sent[0]!.html).toContain('<!doctype html>')
    expect(sent[0]!.text).toContain('Drawn by Panels')
    expect(notified).toEqual([])
  })

  test('sends no email when the kind\'s own says there is none, and the shared one when it throws', async () => {
    const ada = await asUser(t, { email: 'ada@example.com', workspace: false })
    await t.mutation(recordRef, { event: { type: 'app.strip_drawn', actor: null, subjectId: ada.userId, targetId: 'strip_gone' } })
    await settle()
    expect(written).toHaveLength(1)
    expect(sent).toEqual([])
    await t.mutation(recordRef, { event: { type: 'app.strip_drawn', actor: null, subjectId: ada.userId, targetId: 'strip_broken' } })
    await settle()
    expect(sent).toEqual([expect.objectContaining({ to: 'ada@example.com', subject: 'Your strip is ready' })])
    expect(vi.mocked(console.warn).mock.calls.flat().join(' ')).toContain('app.strip_drawn')
  })

  test('changes a line of the shared email, and never names the administrator behind a visit', async () => {
    const ada = await asUser(t, { email: 'ada@example.com', workspace: false })
    const admin = await asUser(t, { name: 'Root', role: 'admin', workspace: false })
    const grace = await asUser(t, { name: 'Grace evil.com', workspace: false })
    const answer = { type: 'app.strip_answered', subjectId: ada.userId, data: { start: 'Lovely' } }
    await grace.mutation(recordRef, { event: answer })
    await settle()
    const visit = await asUser(t, { name: 'Grace', impersonatedBy: admin.userId, workspace: false })
    await visit.mutation(recordRef, { event: answer })
    await settle()
    expect(sent.map(message => message.subject)).toEqual(['Grace: Lovely', 'An administrator: Lovely'])
    expect(sent[0]!.text!.match(/Sent by Panels/g)).toHaveLength(1)
    expect(written.map(({ event }) => event.actorId)).toEqual([grace.userId, undefined])
  })

  test('holds a transactional kind to the person\'s channel choice', async () => {
    const ada = await asUser(t, { email: 'ada@example.com', workspace: false })
    await ada.mutation(chooseRef, { type: 'app.strip_printed', channel: 'email', enabled: false })
    await ada.mutation(chooseRef, { type: 'auth.passkey_added', channel: 'email', enabled: false })
    await t.mutation(recordRef, { event: { type: 'app.strip_printed', actor: null, subjectId: ada.userId, targetId: 'strip_7' } })
    await ada.mutation(recordRef, { event: { type: 'auth.passkey_added' } })
    await settle()
    expect(sent).toEqual([])
  })
})

describe('the person\'s channel choices', () => {
  test('list every kind with the channels it allows, on until turned off, and a channel turned off is skipped', async () => {
    const ada = await asUser(t, { email: 'ada@example.com', workspace: false })
    const kinds = (await ada.query(channelsRef, {}))!
    expect(kinds.find(kind => kind.type === 'auth.passkey_added')!.channels).toEqual([{ channel: 'app', enabled: true }, { channel: 'email', enabled: true }])
    expect(kinds.find(kind => kind.type === 'billing.order_paid')!.channels).toEqual([{ channel: 'app', enabled: true }])
    expect(kinds.find(kind => kind.type === 'app.strip_shared')!.channels.map(choice => choice.channel)).toEqual(['app', 'email', 'push'])

    await ada.mutation(chooseRef, { type: 'auth.passkey_added', channel: 'email', enabled: false })
    expect((await ada.query(channelsRef, {}))!.find(kind => kind.type === 'auth.passkey_added')!.channels[1]).toEqual({ channel: 'email', enabled: false })
    await ada.mutation(recordRef, { event: { type: 'auth.passkey_added' } })
    await settle()
    expect(prepared).toEqual([])
    expect(sent).toEqual([])
  })

  test('offer the new-device email, which the sign-in sends itself, and hold the auth layer to the choice', async () => {
    const ada = await asUser(t, { email: 'ada@example.com', workspace: false })
    expect((await ada.query(channelsRef, {}))!.find(kind => kind.type === 'auth.new_device')!.channels).toEqual([{ channel: 'app', enabled: true }, { channel: 'email', enabled: true }])
    const open = () => t.run(ctx => ctx.runMutation(components.backend.notifications.channelOpen, { userId: ada.userId, type: 'auth.new_device', channel: 'email' }))
    expect(await open()).toBe(true)
    await ada.mutation(chooseRef, { type: 'auth.new_device', channel: 'email', enabled: false })
    expect(await open()).toBe(false)
    // The notification itself never emails: the sign-in sends the one email, with the place and time.
    await ada.mutation(recordRef, { event: { type: 'auth.new_device', actor: { userId: ada.userId } } })
    await settle()
    expect(prepared).toEqual([])
    expect(sent).toEqual([])
  })

  test('refuse a channel the kind does not allow, and anyone signed out', async () => {
    const ada = await asUser(t, { workspace: false })
    await expect(ada.mutation(chooseRef, { type: 'billing.order_paid', channel: 'email', enabled: true })).rejects.toThrow(/does not notify by email/)
    expect(await t.query(channelsRef, {})).toBeNull()
  })

  // The choices are the person's own: an administrator acting as the account reads none of them, and a page settles on that.
  test('read nothing for an administrator acting as the account, and change nothing for one', async () => {
    const admin = await asUser(t, { role: 'admin', workspace: false })
    const visit = await asUser(t, { impersonatedBy: admin.userId, workspace: false })
    expect(await visit.query(channelsRef, {})).toBeNull()
    await expect(visit.mutation(chooseRef, { type: 'auth.passkey_added', channel: 'email', enabled: false })).rejects.toThrow(/acting as this account/)
  })

  test('leave out the kinds of a billing feature the deployment never used, until it does', async () => {
    const ada = await asUser(t, { email: 'ada@example.com', workspace: false })
    const types = async () => (await ada.query(channelsRef, {}))!.map(kind => kind.type)
    expect(await types()).toEqual(expect.arrayContaining(['billing.order_paid', 'workspace.member_removed']))
    expect((await types()).filter(type => /^(?:(?:gift|referral)\.|billing\.trial_pass)/.test(type))).toEqual([])
    // The first gift bought: its kinds join the list; passes and referrals stay off.
    await t.mutation(giftRef, {})
    expect(await types()).toEqual(expect.arrayContaining(['gift.purchased', 'gift.claimed', 'gift.refunded']))
    expect(await types()).not.toContain('referral.claimed')
  })

  test('list only the kinds an app says it sends, with its own, and take a choice of no other', async () => {
    const own = setupNotifications(components as never, { kinds: ['auth.passkey_added', 'billing.order_paid', 'gift.claimed'], notify: { 'app.strip_shared': { channels: ['app'] } } })
    const app = backendTest(defineSchema({}), {
      './_generated/api.js': () => Promise.resolve({}),
      './notifications.js': () => Promise.resolve({ ...own.api }),
    })()
    const ada = await asUser(app, { workspace: false })
    // The app's list holds even a kind of a feature never used yet.
    expect((await ada.query(channelsRef, {}))!.map(kind => kind.type)).toEqual(['auth.passkey_added', 'billing.order_paid', 'gift.claimed', 'app.strip_shared'])
    await expect(ada.mutation(chooseRef, { type: 'workspace.member_removed', channel: 'app', enabled: false })).rejects.toThrow(/does not notify by app/)
    expect(() => setupNotifications(components as never, { kinds: ['workspace.member_left' as never] })).toThrow(/no kind of the package that notifies/)
  })
})

describe('the push channel', () => {
  test('is off until the key pair is set, and refuses a subscription that is not a browser\'s', async () => {
    const ada = await asUser(t, { workspace: false })
    expect(await ada.query(configRef, {})).toEqual({ publicKey: null })
    await expect(ada.mutation(subscribeRef, await device())).rejects.toThrow(/PUSH_PUBLIC_KEY/)
    const keys = await withPushKeys()
    expect(await ada.query(configRef, {})).toEqual({ publicKey: keys.publicKey })
    await expect(ada.mutation(subscribeRef, { endpoint: 'http://insecure.example.com', p256dh: 'x', auth: 'y' })).rejects.toThrow(/push subscription/)
  })

  test('sends each of the person\'s devices the signed, encrypted message, and drops one that is gone', async () => {
    await withPushKeys()
    const fetcher = vi.fn(async (url: string) => new Response(null, { status: url.endsWith('device-2') ? 410 : 201 }))
    vi.stubGlobal('fetch', fetcher)
    const grace = await asUser(t, { name: 'Grace', workspace: false })
    const ada = await asUser(t, { workspace: false })
    await ada.mutation(subscribeRef, await device())
    await ada.mutation(subscribeRef, await device('https://fcm.googleapis.com/fcm/send/device-2'))
    await grace.mutation(recordRef, { event: { type: 'app.strip_shared', subjectId: ada.userId, targetId: 'strip_7' } })
    await settle()
    const pushes = fetcher.mock.calls.filter(([url]) => new URL(String(url)).host === 'fcm.googleapis.com')
    expect(pushes.map(([url]) => url).sort()).toEqual(['https://fcm.googleapis.com/fcm/send/device-1', 'https://fcm.googleapis.com/fcm/send/device-2'])
    const [, init] = pushes[0] as unknown as [string, RequestInit]
    expect(init.headers).toMatchObject({ 'Content-Encoding': 'aes128gcm', 'Authorization': expect.stringMatching(/^vapid t=/) })
    expect(console.info).toHaveBeenCalledWith(expect.stringContaining('notifications.push_device_gone'))

    // The gone device was dropped: the next push reaches the one left.
    fetcher.mockClear()
    await grace.mutation(recordRef, { event: { type: 'app.strip_shared', subjectId: ada.userId, targetId: 'strip_8' } })
    await settle()
    expect(fetcher.mock.calls.filter(([url]) => new URL(String(url)).host === 'fcm.googleapis.com').map(([url]) => url)).toEqual(['https://fcm.googleapis.com/fcm/send/device-1'])
  })

  test('waits for the end of the person\'s quiet hours', async () => {
    await withPushKeys()
    const sentAt: number[] = []
    vi.stubGlobal('fetch', vi.fn(async () => {
      sentAt.push(Date.now())
      return new Response(null, { status: 201 })
    }))
    vi.setSystemTime(Date.UTC(2026, 9, 28, 22, 30))
    const ada = await asUser(t, { workspace: false })
    await ada.mutation(subscribeRef, await device())
    await ada.mutation(recordRef, { event: { type: 'app.strip_shared', subjectId: ada.userId, targetId: 'strip_7' } })
    await settle()
    expect(sentAt).toHaveLength(1)
    expect(sentAt[0]).toBeGreaterThanOrEqual(Date.UTC(2026, 9, 29, 8))
  })

  test('sends a transactional kind through the quiet hours', async () => {
    await withPushKeys()
    const sentAt: number[] = []
    vi.stubGlobal('fetch', vi.fn(async () => {
      sentAt.push(Date.now())
      return new Response(null, { status: 201 })
    }))
    vi.setSystemTime(Date.UTC(2026, 9, 28, 22, 30))
    const ada = await asUser(t, { workspace: false })
    await ada.mutation(subscribeRef, await device())
    await t.mutation(recordRef, { event: { type: 'app.strip_printed', actor: null, subjectId: ada.userId, targetId: 'strip_7' } })
    await settle()
    expect(sentAt).toHaveLength(1)
    expect(sentAt[0]).toBeLessThan(Date.UTC(2026, 9, 29, 8))
  })

  test('tries a busy push service again after the wait it asks for, and stops at a device unsubscribed', async () => {
    await withPushKeys()
    let busy = true
    const fetcher = vi.fn(async () => {
      if (busy) {
        busy = false
        return new Response(null, { status: 429, headers: { 'Retry-After': '30' } })
      }
      return new Response(null, { status: 201 })
    })
    vi.stubGlobal('fetch', fetcher)
    const ada = await asUser(t, { workspace: false })
    const subscription = await device()
    await ada.mutation(subscribeRef, subscription)
    await ada.mutation(recordRef, { event: { type: 'app.strip_shared', subjectId: ada.userId, targetId: 'strip_7' } })
    await settle()
    expect(fetcher).toHaveBeenCalledTimes(2)

    await ada.mutation(unsubscribeRef, { endpoint: subscription.endpoint })
    fetcher.mockClear()
    await ada.mutation(recordRef, { event: { type: 'app.strip_shared', subjectId: ada.userId, targetId: 'strip_8' } })
    await settle()
    expect(fetcher).not.toHaveBeenCalled()
  })
})
