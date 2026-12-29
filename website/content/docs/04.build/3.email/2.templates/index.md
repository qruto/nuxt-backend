---
title: Customize email templates
description: "Give every email your logo, colors and words, write emails of your own in the same layout, send each one in its reader's language, and look at it before it goes out."
kind: how-to
capability: email
api: /docs/reference/api/email
navigation:
  title: Customize templates
  icon: i-lucide-layout-template
---

Every email your app sends uses one layout: your logo or name at the top, the message on a card, and a footer that says who sent it. It works in light and dark, and there is always a plain-text version. Set your brand once, and all of them change.

## Brand

Write your brand in `app.config.ts`. Your pages and your emails both read it:

```ts [app/app.config.ts]
export default defineAppConfig({
  backend: {
    brand: {
      name: 'Panels',
      logo: '/email-logo.png',
      address: 'Panels Ltd., 1 Market St, San Francisco, CA 94105',
    },
  },
})
```

| Key | What it does |
|---|---|
| `name` | The name at the top, in the footer, and in a passkey prompt. Without it, the name in `EMAIL_FROM`, or your site's host. |
| `logo` | Shown in place of the name, 32 px high. Use a PNG with a transparent background that works on light and dark. Some mail apps hide images, and then show the name. |
| `address` | Your postal address, in the footer of marketing emails. |

The module copies these into `backend/config.generated.ts`. Commit that file, because your backend is deployed with it.

::warning
Marketing email must include the sender's postal address in most countries. Set `address` before you send any. `npx nuxt-backend doctor --prod` fails without it once you have [topics](/docs/build/email/preferences).
::

### Colors and fonts

```ts [backend/backend.ts]
export const backend = defineBackend({
  ...config,
  email: {
    theme: {
      colors: { background: '#fff7e6', card: '#ffffff', text: '#1c1620', accent: '#d500f9', accentText: '#ffffff' },
      fonts: { heading: "'Arial Black', Arial, sans-serif" },
    },
  },
})
```

`accent` is the color of buttons and codes, and `accentText` the text on them. Colors are hex values. The dark version is worked out from the light one. To choose it yourself, set `dark`, with the same keys. Most mail apps load no web fonts, so end `heading` and `body` with a font that every device has.

## Change one email

Each email the package sends has a template. Replace any of them under `templates`. You get the email's data and, in the second argument, the original as `byDefault`:

```ts [backend/backend.ts]
email: {
  templates: {
    invite: (data, { byDefault }) => ({
      ...byDefault(data),
      subject: `${data.inviterName || data.inviterEmail} wants you on ${data.workspaceName || 'their workspace'}`,
    }),
    welcome: ({ email, name }) => ({
      to: email,
      subject: 'Welcome to Panels',
      blocks: [
        { heading: `Hi ${name}!` },
        { paragraph: 'Your studio is ready. Start with one idea, and we draw the rest.' },
        { button: { label: 'Open my studio', url: 'https://panels.app/studio' } },
      ],
    }),
  },
},
```

Return `blocks` to keep the layout, or `html` and `text` to write the whole email yourself.

| Template | Sent |
|---|---|
| `otp` | A code to sign in or to check an address. |
| `welcome` | Once, after sign-up. |
| `invite` | An invitation to a workspace. |
| `notification` | A [notification](/docs/build/email/notifications) by email, whatever its kind. |
| `newDevice`, `passkeyRecovered`, `emailChanged` | Something about the account's security changed. |
| `accountBanned` | An administrator banned the account: until when, why, and [how to contest it](/docs/build/auth/admin#what-an-administrator-may-do). |
| `deletionScheduled`, `deletionCanceled` | An account is about to be deleted, or is kept after all. |
| `topicConfirmation` | Someone must confirm that they want a [newsletter](/docs/build/email/preferences#double-opt-in). |
| `gift`, `giftPassEnding`, `renewalReminder`, `withdrawalReceipt`, `withdrawalReceived` | Gifts and subscriptions. |
| `purchaseConfirmation` | Someone bought credits and [gave up the right to withdraw](/docs/ship/compliance/subscriptions). |
| `waitlistConfirmation`, `waitlistFriendJoined`, `waitlistAdmitted` | The [waitlist](/docs/build/growth/launch/waitlist). |
| `reportReceived`, `noticeReceived`, `noticeDecided`, `contentRestricted`, `appealDecided` | [Reports](/docs/ship/compliance/moderation) about content. |

The [reference](/docs/reference/api/email#emailtemplates) has the data of each one. Some of these emails include information the law asks for, such as the appeal link in `contentRestricted`. If you rewrite one, keep that information.

The second argument also has `t` (the words, in the reader's language), `locale`, `brand`, `theme` and `link(url)`, which points a link at the page in the reader's language.

::warning
Names and workspace names are typed by users. `blocks` and the `html` tag from `nuxt-backend/email` make them safe. Don't build `html` in any other way, or a user can put markup into mail from your domain.
::

In `invite`, links and domains are already taken out of `inviterName` and `workspaceName`. A name that was nothing else arrives empty, so have something to show in its place, such as `inviterEmail`.

### One email per notification kind

All notifications share the `notification` template. Look at `type` to treat one of them differently:

```ts [backend/backend.ts]
notification: (data, { byDefault, link }) => data.type !== 'app.strip_printed'
  ? byDefault(data)
  : {
      to: data.email,
      subject: data.words.title,
      blocks: [
        { heading: data.words.title },
        { paragraph: `${data.fields.copies} copies ship today.` },
        { button: { label: 'Track it', url: link(data.link) } },
      ],
    },
```

`words` are the title and body the person also sees in the app, and `fields` the values you recorded with the [event](/docs/build/email/notifications#notify-people-about-your-own-events).

## Write an email of your own

`compose` puts your own message in the same layout:

```ts [backend/strips.ts]
const message = await backend.email.compose(({ brand }) => ({
  to: ctx.user.email,
  subject: `Your strip is ready: ${strip.title}`,
  blocks: [
    { kicker: 'Ready to read' },
    { heading: strip.title },
    { paragraph: 'We drew all four panels.' },
    { button: { label: 'Open it', url: `${brand.url}/strips/${strip._id}` } },
    { note: 'You get this because you asked us to draw it.' },
  ],
}), { locale: ctx.user.locale })

await backend.email.send(ctx, message)
```

| Block | What it is |
|---|---|
| `{ kicker }` | A short line above the title. |
| `{ heading }` | The title. |
| `{ paragraph }` | Text. A line break stays a line break. |
| `{ code }` | A code, in large type. |
| `{ button: { label, url } }` | A button. The URL starts with `https://`, `http://` or `mailto:`. |
| `{ note }` | Small print. |

Everything in a block is plain text, so a title that a user typed is safe. The plain-text version and the line that mailboxes preview are written for you.

## Write in each reader's language

Your app remembers each person's language and writes their emails in it. English, German, Spanish, French and Russian are already translated. For another language, or for words of your own, use the translation files that your pages use.

### Translate the emails

Pass your message files to your backend:

```ts [backend/backend.ts]
import de from '../i18n/locales/de.json'
import pt from '../i18n/locales/pt.json'

export const backend = defineBackend({
  ...config,
  email: { messages: { de, pt } },
})
```

The package's words are under `backend.email`, next to the words of its [pages and components](/docs/build/ui/customize/labels#translate-the-ui):

```json [i18n/locales/pt.json]
{
  "backend": {
    "email": {
      "welcome": { "subject": "Bem-vindo", "greetingNamed": "Olá, {name}!" }
    }
  }
}
```

[Labels](/docs/reference/configuration/labels) lists every key. You can translate only some of them: a missing one uses the package's own translation if there is one, and then English.

Use the same language codes as your i18n setup. Emails are written only in a language your app offers: the ones in `messages`, plus `defaultLocale` (English unless you set it). To also use one of the package's translations, name it in `locales`:

```ts
email: { messages: { de }, defaultLocale: 'de', locales: ['de', 'en', 'es'] }
```

Words you set in `app.config.ts` are the same in every language. If you write in more than one, keep them in the message files ([One language or many](/docs/build/ui/customize/labels#one-language-or-many)).

### The recipient's language

An account has a `locale`. It is set when the person signs up, and changes when they switch language with `@nuxtjs/i18n` or on their profile page. `ctx.user.locale` reads it.

Each email the package sends uses the first of these languages that is known:

1. The `locale` you pass with the email.
2. The language of the account with that address.
3. For a sign-in code, the language of the page that asked for it.
4. The language of the person who sends it, for an invitation or a gift.
5. Your `defaultLocale`.

### Localized links

If your pages have the language in their address, as in `/pt/invite`, set `localePaths`, and the links in emails follow:

```ts
email: { messages: { pt }, localePaths: 'prefix_except_default' }
```

Use the same value as the `strategy` of `@nuxtjs/i18n`. Only links to your own site change.

### Your own emails, translated

In [`compose`](#write-an-email-of-your-own) and in a template, `t` reads your own keys from the same files:

```ts [backend/strips.ts]
const message = await backend.email.compose(({ t }) => ({
  to: ctx.user.email,
  subject: t('strips.readySubject', { title: strip.title }),
  blocks: [{ heading: strip.title }, { paragraph: t('strips.readyBody') }],
}), { locale: ctx.user.locale })
```

```json [i18n/locales/de.json]
{
  "strips": {
    "readySubject": "Fertig: {title}",
    "readyBody": "Die vier Bilder sind gezeichnet."
  }
}
```

### Test a translation

```ts [test/emails.test.ts]
import { renderEmail } from 'nuxt-backend/test-utils'
import { expect, it } from 'vitest'
import pt from '../i18n/locales/pt.json'

it('welcomes in Portuguese', async () => {
  const message = await renderEmail('welcome', { email: 'ada@example.com', name: 'Ada' }, { locale: 'pt', messages: { pt } })
  expect(message.subject).toBe('Bem-vindo')
})
```

## Copy a template into your app

If you want to edit a template line by line, copy its source:

```bash
npx nuxt-backend eject email:invite
```

```ts [backend/emails/invite.ts]
// nuxt-backend eject: email:invite@0.2.0
// Sent in place of the packaged `invite` email: ../backend.ts lists it in `defineBackend({ email: { templates } })`.
import type { EmailData, EmailMessage, EmailRenderContext } from 'nuxt-backend/email'
import { linkBlocks } from 'nuxt-backend/email'

/**
 * The `invite` email: who invites the person to which workspace, in which
 * role, and the link that accepts. Both names are the inviter's own text,
 * mailed from the app's domain, so they come with every link and domain taken
 * out. A workspace name that was nothing else is empty, and leaves the
 * sentences that name none.
 */
export function invite({ email, url, inviterName, inviterEmail, workspaceName, role }: EmailData<'invite'>, context: EmailRenderContext): EmailMessage {
  const { t } = context
  const inviter = inviterName || inviterEmail
  const intro = workspaceName ? t('email.invite.intro', { inviter, workspace: workspaceName, role }) : t('email.invite.introUnnamed', { inviter, role })
  const link = context.link(url)
  return {
    to: email,
    subject: workspaceName ? t('email.invite.subject', { workspace: workspaceName }) : t('email.invite.subjectUnnamed'),
    blocks: [{ paragraph: intro }, ...linkBlocks(link, t('email.invite.action'), context)],
    text: `${intro}\n\n${link}`,
    preheader: intro,
  }
}
```

The command also adds the template to `email: { templates }` in `backend/backend.ts`. If it can't read your `defineBackend` call, it prints the line to add.

From then on the file is yours. After an upgrade, `npx nuxt-backend upgrade` shows what changed in the original, so you can copy a fix into your file ([Copy the source](/docs/build/ui/customize#eject)).

## See every email

The **Email** tab in [DevTools](/docs/start/dev-loop#see-your-backend-in-devtools) shows every email with example data, in each language, light and dark, at phone width. Its send button sends the email you are looking at to a test address.

`backend.email.previews()` gives you the same list in code, for a page of your own.

## Test it

`renderEmail` renders one email without a deployment. Give it the same options you give your backend:

```ts [backend/emails/invite.test.ts]
import { renderEmail } from 'nuxt-backend/test-utils'
import { expect, test } from 'vitest'
import { invite } from './invite'

test('the invitation names the workspace', async () => {
  const message = await renderEmail('invite', {
    email: 'kai@example.com',
    url: 'https://panels.app/accept-invitation?id=1',
    inviterName: 'Ada',
    inviterEmail: 'ada@example.com',
    workspaceName: 'Studio Nine',
    role: 'member',
  }, { templates: { invite } })
  expect(message.subject).toContain('Studio Nine')
})
```

A template that throws stops the email, and the log names the template.

## Related

- [Send an email](/docs/build/email/sending): send what you composed.
- [Change and translate the words](/docs/build/ui/customize/labels): without writing a template, and with the same files for your pages.
- [`nuxt-backend/email`](/docs/reference/api/email): every template's data.
- [Let users edit their profile](/docs/build/auth/accounts#language): where people pick their language.
