---
title: Receive email
description: "Let people answer your emails, write to a workspace, reach your team through a contact form, and get replies from one support inbox."
kind: how-to
capability: email
playground: /playground/contact
navigation:
  title: Receiving
  icon: i-lucide-mail-open
---

People can write back to your app. Start with a contact form, which needs no email setup. With a receiving domain, people can also answer your emails, and your code gets each answer with the person and the thread it belongs to.

## A contact form

Turn it on, and put it on a page:

```ts [backend/backend.ts]
export const backend = defineBackend({
  ...config,
  email: {
    contact: { to: 'support@panels.app' },
  },
})
```

```vue [app/pages/contact.vue]
<template>
  <main>
    <h1>Contact us</h1>
    <ContactForm />
  </main>
</template>
```

A visitor gives a name, an address and a message of 10 to 2,000 characters. Someone who is signed in only writes the message, so the same form works for feedback.

Your administrators read the messages in the **Inbox** tab of the [admin console](/docs/build/auth/admin). A copy goes to the address in `to`, and your answer goes to the person. Without `to`, as in `contact: {}`, messages stay in the console.

The form is protected for you:

- It uses your [bot protection](/docs/build/auth/sign-in/bots). In production, the form refuses every message until that is set up.
- It limits how many messages one person can send, and how many arrive in total ([Limits](/docs/ship/security/rate-limits)).
- It never sends email to the address a visitor types. Otherwise anyone could use your form to send mail to other people.

To build your own form, use `useContactForm()` from `#backend/headless`: the same checks, without the markup.

## Set up the receiving domain

For everything below, your app needs a domain that receives mail:

1. In Resend, add a subdomain such as `in.panels.app`, turn on receiving, and add the MX record it shows you. If the subdomain has other MX records, give this one the lowest number.
2. Name it in your backend, as `inbound.domain`.
3. Run `npx nuxt-backend email sync`. It connects the events and tells you what is still missing. Each deployment has a webhook of its own at Resend, and the command never changes another one's.

In development you can skip the DNS. Resend gives every account an address like `<id>.resend.app`: use that as the domain.

## Let people answer an email

Give the email a reply address made for the person and the thread:

```ts [backend/comments.ts]
await backend.email.send(ctx, {
  to: author.email,
  subject: `New comment on ${strip.title}`,
  text: comment.body,
  replyTo: [await backend.email.replyAddress(ctx, { userId: author.id, thread: `strip:${strip._id}` })],
})
```

The answer arrives in `onReply`:

```ts [backend/backend.ts]
email: {
  inbound: {
    domain: 'in.panels.app',
    onReply: async (ctx, { userId, thread, message }) => {
      await ctx.runMutation(internal.comments.addReply, { userId, thread, text: message.text })
    },
  },
},
```

You can trust `userId` and `thread`. The package lets a reply through only if it comes from that person's own address, and their account isn't banned. If they forward the reply address, nobody else can use it. An address works for a year after its last use.

`message` has the sender, the subject, the text, the results of the sender checks (`authentication`), and the names and sizes of attachments. To read an attachment, ask Resend for it with the message's id. A picture inside the mail is an attachment too: `message.html` refers to it as `cid:…`, the attachment's `content_id`.

## Give a workspace an address

Mail to `<slug>@in.panels.app` belongs to the workspace with that slug. Mail to a slug it had before still reaches it, and no other workspace can take that slug:

```ts [backend/backend.ts]
email: {
  inbound: {
    domain: 'in.panels.app',
    onWorkspaceMail: async (ctx, { workspaceId, message }) => {
      await ctx.runMutation(internal.receipts.file, { workspaceId, from: message.from, text: message.text })
    },
  },
},
```

::warning
Anyone can write to such an address, and the sender's name can be false. The package drops mail that fails the sender's own rules (DMARC), but many domains have none, and their mail gets through. Only when `message.authentication?.dmarc` is `'pass'` is the sender's address proven. Otherwise, never let `message.from` decide who may do something.
::

## The support inbox

With a support address, your team answers from one place, and each conversation stays together:

```ts [backend/backend.ts]
email: {
  inbound: { domain: 'in.panels.app', support: 'support@in.panels.app' },
},
```

`npx nuxt-backend email sync` creates the inbox at Resend. Mail to the address starts a conversation there, and so does each message from your contact form. Your team answers in Resend, or in the **Inbox** tab of the admin console. The person gets the answer from your support address.

An email can ask for its answer to go to another address (`Reply-To`), and a sender can use a false name. So the console shows two things before you answer: a message whose sender isn't proven says **Sender not verified**, and the reply form names the address your answer goes to. Check both before you write anything about somebody's account.

## Good to know

::warning
The text of an email can hold anything, including instructions meant for an AI. If you give it to a model, treat it as data ([Keep content safe](/docs/build/ai/content-safety#guard-against-prompt-injection)).
::

- Messages are personal data. They are deleted after 90 days, or earlier with the account that sent them.
- The deployment keeps up to 20,000 characters of text and never the HTML.
- One mail reaches at most 20 of the addresses on your domain, however many it names.
- If your function throws, Resend delivers the mail again, for about a day. No limit drops it then, and a mail to several addresses still reaches the others. Write the function so that running twice does no harm.

- Mail has [limits](/docs/reference/backend/limits): 30 an hour from one sender, 1,000 to one address, and 3,000 each for replies, workspace mail and support mail. Mail whose sender isn't proven is counted apart, so a flood of it never takes the place of real mail. If a proven sender's mail comes past the last limit, it isn't lost: Resend delivers it again later.

| In the log | Why the mail was dropped |
|---|---|
| `dmarc` | It didn't prove who sent it. |
| `sender_mismatch` | A reply from somebody else, or from a banned account. |
| `rate_limited` | Too much mail from one sender, or to one address. |
| `unknown_recipient` | Nobody has that address. |

## Test it

Open your contact page on the dev deployment, signed out, and send a message from `delivered@resend.dev`. It shows up in the **Inbox** tab at once. With a key, the copy for your team goes to `delivered@resend.dev` instead of their real address, so you can read it in the [dev inbox](/docs/test/sandboxes#read-test-mail-in-the-dev-inbox).

A preview or a sandbox keeps the message in the console and sends no copy, because its dev inbox may be public.

## Related

- [Resend](/docs/build/email/resend): the domain and the inbox.
- [Run the admin console](/docs/build/auth/admin): where your team reads the messages.
- [Turn on bot protection](/docs/build/auth/sign-in/bots): the check in front of the form.
- [`<ContactForm>`](/docs/reference/components/shell#contactform): its props, slots and events.
