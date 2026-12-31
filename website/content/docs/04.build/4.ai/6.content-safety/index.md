---
title: Keep content safe
description: "Check prompts and uploads before you spend money on them, let people report what slips through, and decide about reports in the admin console."
kind: how-to
status: experimental
capability: protection
navigation:
  title: Content safety
  icon: i-pixelarticons-alert
---

When people can type prompts and upload photos, some of what they send will break your rules. You can do three things about it: check content before it is used, let people report what slips through, and decide about the reports.

The check is made by a second model, called a classifier, that reads content and says what is wrong with it. It needs the [`ai` key](/docs/build/ai#turn-it-on).

::warning
A classifier makes mistakes both ways: it misses some harmful content, and flags some that is fine. Keep the report button and a way to appeal. It also checks only what you give it. **What a model answers or draws isn't checked by itself.** [Check that yourself](#check-what-a-model-made) if your app shows it to others.
::

## Check prompts

Say what to check with `moderate`:

```ts [backend/captions.ts]
import { streamText } from 'ai'
import { v } from 'convex/values'
import { backend } from './backend'

export const { start: startCaption, body: captionBody } = backend.ai.stream({
  name: 'caption',
  meter: 'credits',
  cost: { estimate: 5, creditsPerUsd: 1000, round: 'up', minimum: 1 },
  moderate: ({ prompt }) => ({ text: prompt }),
  args: { prompt: v.string() },
  handler: async (ctx, { prompt }, { append }) => {
    const result = streamText({ model: ctx.model(), prompt })
    for await (const chunk of result.textStream) await append(chunk)
  },
})
```

A prompt that isn't allowed is refused with `invalid_input` and the reason `content_blocked`, and the person pays nothing. Where you set `moderate` decides when the check runs:

| On | `moderate` | When it runs |
|---|---|---|
| A metered action or a stream | A function that returns `text`, `images` or both | Before any credits are reserved |
| A chat | `true` | Before the reply. A flagged message costs nothing and is hidden, and a failed reply takes its place |
| A job | A function, like an action's | As the first step, before the charge. The job fails, and the credits go back |

You pay for each check, not the person. It shows up in your [costs](/docs/build/ai/models#see-what-it-cost).

### Which classifier reads images

The classifier depends on your [gateway](/docs/build/ai/models/gateway), and on whether there is an image to check:

| Your gateway | Text alone | Images, with or without text |
|---|---|---|
| Convex | Llama Guard 4 | Llama Guard 4 |
| Vercel | `openai/gpt-oss-safeguard-20b` | Llama Guard 4 |
| Vercel, [pinned to the EU](/docs/build/ai/models#pin-inference-to-the-eu) | `openai/gpt-oss-safeguard-20b` | None |

Nobody serves Llama Guard 4 in the EU. So with `inferenceRegion: 'eu'`, a check with images is refused as `unavailable`. It never counts as safe. Name an [image provider](/docs/build/ai/content-safety/providers) to check images there.

To use another classifier, set `moderation: { model }`.

## Check uploads

For a file, use `backend.storage.acceptUpload`. It runs your own check first, so nobody can have you pay to check a file that isn't theirs. Then it checks what the image shows, and deletes an upload that is refused ([Check what a photo shows](/docs/build/data/files/checked-uploads#check-what-a-photo-shows)).

For anything else, call `requireSafe` in an action. It refuses content that isn't allowed:

```ts [backend/comics.ts]
import { v } from 'convex/values'
import { backend, user } from './backend'

export const checkTitle = user.action({
  args: { title: v.string() },
  returns: v.null(),
  handler: async (ctx, { title }) => {
    await backend.ai.requireSafe(ctx, { text: title })
    return null
  },
})
```

It takes `images` too, by file id. Make sure first that the caller may use the file.

To decide yourself, use `backend.ai.moderate()`. It returns the result instead of refusing:

```ts
const { blocked, categories } = await backend.ai.moderate(ctx, { text: title }, { subject: comicId, stage: 'title' })
```

The third argument is optional. It says in your words what was checked and where, for the record.

One check takes up to 8 images. An SVG, or a file that isn't an image, is refused as `unsupported_type`.

### When a check can't be made

If the classifier doesn't answer within 30 seconds, fails, or answers something unclear, the content is refused as `unavailable`. It may pass when the person tries again. While AI is [paused](/docs/build/ai/models#pause-ai), every check is refused too.

## Check what a model made

Nothing does this for you. Check a picture in the step that made it, before anyone sees it:

```ts [backend/comics.ts]
import { v } from 'convex/values'
import { backend } from './backend'
import { jobs } from './jobs'

export const checkPage = jobs.step({
  args: { comicId: v.id('comics'), imageId: v.string(), page: v.number() },
  handler: async (ctx, { comicId, imageId, page }) => {
    await backend.ai.requireSafe(ctx, { images: [imageId] }, { subject: comicId, stage: 'output' })
  },
})
```

In a job's step, the record names the person who started the job. With [image providers](/docs/build/ai/content-safety/providers), the stage `'output'` also uses stricter thresholds.

## Set a moderation policy

Without settings, anything the classifier flags is refused. Some flags are harmless: a house number counts as privacy, and a cartoon shirt as someone's intellectual property. Say what matters to you:

```ts [backend/backend.ts]
ai: {
  moderation: {
    // Refused: violent and sexual crimes, children's safety, weapons, hate, self-harm, sexual content.
    block: ['S1', 'S3', 'S4', 'S9', 'S10', 'S11', 'S12'],
    // Refused, and shown to an administrator.
    escalate: ['S4'],
    log: { ttl: 365 * DAY },
  },
},
```

- **`block`** lists what is refused. Anything else is let through, and recorded. Use Llama Guard's codes [`S1` to `S14`](https://www.llama.com/docs/model-cards-and-prompt-formats/llama-guard-4/), or the [shared names](/docs/build/ai/content-safety/providers#read-the-categories) such as `hate`. Anything flagged without a code the package knows is always refused.
- **`escalate`** lists what an administrator should look at. It stands out in the console's **Moderation** tab, and is logged as an error, so your [monitoring](/docs/operate/monitoring) can alert you. It must be in `block` too.
- **`log`** says how long to keep a record of each flag, with `DAY` from `nuxt-backend/server`. Left out, it is 183 days, the six months the EU's Digital Services Act gives people to complain. `false` keeps none, and then `escalate` can't be used.

A record says what kind of content it was, who it came from and what was decided. It never holds the content itself.

::warning
Deleting an account deletes the records about it, with one exception. Records that were escalated, or refused as sexual content involving children, stay until their days are over. The person's name is replaced with a code. You may be obliged to keep such evidence (GDPR Art. 17(3)). Ask a lawyer how long.
::

## Guard against prompt injection

Prompt injection is text that tells the model to do something you didn't ask for. It can be in anything the model reads: a message, a [document](/docs/build/ai/chat/knowledge-search), an [email](/docs/build/email/inbound), or words drawn in a photo.

It is first on OWASP's list of [risks for AI apps](https://genai.owasp.org/llmrisk/llm01-prompt-injection/), and nothing stops all of it. The classifier doesn't look for it. So build your app so that it can do little harm:

- **Keep secrets out of prompts.** Assume that people can read everything the model sees.
- **Don't let the model change things.** If you give it tools, let them only read what this person may see, or ask the person before they act.
- **Don't trust the answer.** Show it as text, never as HTML. Validate data in it before you store it.
- **Keep other people's text apart** from your instructions, marked as a quote. It helps, but isn't a guarantee.
- **Limit the cost.** Credits and [rate limits](/docs/ship/security/rate-limits) cap what an attack can spend ([unbounded consumption](https://genai.owasp.org/llmrisk/llm102025-unbounded-consumption/)).

## Review reports

Tell the console what people can report, and how to hide it:

```ts [backend/backend.ts]
admin: {
  reports: {
    describe: async (ctx, { table, id }) => {
      if (table !== 'strips') return null
      const strip = await ctx.db.get('strips', id as Id<'strips'>)
      return strip && { title: strip.idea, url: `/strips/${id}`, authorId: strip.authorId, files: [] }
    },
    hide: async (ctx, { id }) => ctx.db.patch('strips', id as Id<'strips'>, { hidden: true }),
    restore: async (ctx, { id }) => ctx.db.patch('strips', id as Id<'strips'>, { hidden: false }),
    notify: 'safety@panels.example',
    holdFor: ['child_abuse'],
  },
},
```

- `describe` says what a thing is. Return `null` for anything people may not report. The tab links to its `url`, and whoever decides is rarely in the author's workspace: let the page read it with a function [for administrators](/docs/build/auth/access#protect-backend-functions).
- `hide` and `restore` change your own row. Your queries must leave hidden rows out.
- `locate(ctx, url)` is optional. It finds the thing behind a link, for reports sent through the [public form](/docs/ship/compliance/moderation).
- `notify` is optional: one address or several, told of each report as it comes. Child sexual abuse and intimate images are marked urgent. The email never says who reported it, or what they wrote.
- `holdFor` is optional: the reasons that hide a thing as soon as it is reported. If you dismiss the reports, `restore` shows it again. Once you decided on a thing, a new report no longer hides it by itself.

The [admin console](/docs/build/auth/admin) then has a **Reports** tab, at `/admin?tab=reports`. Requests to remove an intimate image come first, with a deadline of 48 hours, and then what was reported most. For each one, an administrator gives a reason and the ground, your terms or the law, and can:

- **Hide it.** The author gets an email with the reasons and a link to appeal, once, within six months.
- **Dismiss the reports,** if the content is fine.
- **Flag a suspected crime** that threatens someone's life or safety. You report it to the authorities yourself.

Each decision needs a recent sign-in and is recorded in the [activity](/docs/build/auth/admin/audit-log).

## Let people report content

Put a button next to what people may report:

```vue [app/components/ReportButton.vue]
<script setup lang="ts">
import { api } from '#backend/api'

const props = defineProps<{ stripId: string }>()
const report = useMutation(api.backend.reportContent)
const sent = ref(false)

async function send() {
  await report({ subject: { table: 'strips', id: props.stripId }, reason: 'abuse' })
  sent.value = true
}
</script>

<template>
  <p v-if="sent" role="status">
    Thanks. Our team will look at it.
  </p>
  <button v-else @click="send">
    Report this strip
  </button>
</template>
```

The reason is `abuse`, `sexual`, `violence`, `spam`, `intimate`, `child_abuse`, `copyright`, `illegal` or `other`. `details` can say more, in up to 4,000 characters.

A person needs to be signed in, and can send 10 reports an hour. Reporting the same thing twice updates the first report. The author never learns who reported them.

## The law asks for more

If people can post in your app, you may also need a form that works without an account, reasons for each decision, and deadlines. [Moderate user content](/docs/ship/compliance/moderation) has them. This page is not legal advice.

## Test it

Put `[[unsafe]]` in a prompt in a test, and the stand-in classifier flags it ([Test AI calls](/docs/test/functions#test-ai-calls)). Then report a strip in the running app, and hide it in the console: the strip is gone, and the author has an email.

## Related

- [Choose moderation providers](/docs/build/ai/content-safety/providers): better checks for images, and known abuse material.
- [Checked uploads](/docs/build/data/files/checked-uploads): the type and size of a file, which cost nothing to check.
- [Stop bots](/docs/build/auth/sign-in/bots): keep scripts away from your models.
- [Moderate user content](/docs/ship/compliance/moderation): your duties, and the public form.
