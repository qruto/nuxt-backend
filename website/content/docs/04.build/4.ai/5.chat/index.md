---
title: Add chat
description: "Give each person a conversation with an AI model. Replies appear as they are written, are paid for in credits, and are still there after a reload."
kind: how-to
capability: ai
status: experimental
playground: /playground/writers-room
api: /docs/reference/api/ai
source: src/convex/ai/chat.ts
navigation:
  title: Chat
  icon: i-pixelarticons-message-text
---

A chat is a conversation between one person and a model that follows your instructions, such as a writing helper. The messages stay in your database, so the conversation is the same on every device.

## Set it up

Chat uses Convex's [Agent component](https://docs.convex.dev/agents). Install it:

```bash
npm install @convex-dev/agent
```

Then add it to `backend/convex.config.ts`. Delete the first line of that file, the one that says `managed`, so the file is yours, and add two lines:

```ts [backend/convex.config.ts]
import agent from '@convex-dev/agent/convex.config'

// After the other app.use() calls:
app.use(agent)
```

Now define the chat in a file of its own:

```ts [backend/chat.ts]
import { backend } from './backend'

export const { threads, messages, send, remove, reply } = backend.ai.chat({
  name: 'helper',
  model: 'anthropic/claude-sonnet-5.6',
  instructions: 'You help people plan comic strips: a premise, the characters and a punchline. Answer in two paragraphs at most.',
  meter: 'credits',
  cost: { estimate: 50, creditsPerUsd: 1000, round: 'up', minimum: 1 },
})
```

Export all five under these names. `reply` runs in the background, and no browser can call it.

| Option | What it does |
|---|---|
| `name` | Names the chat in your usage reports. Each chat needs its own. |
| `model` | The model that replies. Left out, it is the one in `ai: { model }`. |
| `instructions` | What the model is told before every reply. |
| `meter`, `cost`, `limit`, `allowOverage` | What a reply costs, as for a [metered action](/docs/build/ai/metered-actions#define-a-metered-action). |
| `maxOutputTokens` | The longest reply, in tokens, with the model's thinking counted in. `4000` if you leave it out. |
| `knowledge` | Documents to [answer from](/docs/build/ai/chat/knowledge-search). |
| `moderate` | `true` [checks each message](#check-what-people-write) first. |
| `billTo` | `'app'` when [you pay](#chat-the-app-pays-for). |

## Show it in a page

`useChat` reads the conversation and sends messages:

```vue [app/pages/helper.vue]
<script setup lang="ts">
import { api } from '#backend/api'

definePageMeta({ auth: true })

const chat = useChat(api.chat)
const draft = ref('')

async function submit() {
  const text = draft.value
  draft.value = ''
  await chat.send(text).catch(() => { draft.value = text })
}
</script>

<template>
  <ol aria-live="polite">
    <li v-for="message in chat.messages.value" :key="message.id" :data-role="message.role">
      {{ message.text }}
    </li>
  </ol>
  <p v-if="chat.error.value" role="alert">
    {{ chat.error.value.message }}
  </p>
  <form @submit.prevent="submit">
    <textarea v-model="draft" aria-label="Message" />
    <button :aria-disabled="chat.status.value === 'streaming' || undefined">
      Send
    </button>
  </form>
</template>
```

If a message is refused, for example because the credits ran out, it isn't saved, and the text goes back into the box.

| `useChat` gives you | What it is |
|---|---|
| `messages` | The open conversation, oldest first. Each has an `id`, a `role`, its `text`, and a `status`: `streaming`, `done` or `failed`. |
| `threads` | The person's conversations in this workspace, newest first, up to 100. The title is the start of the first message. |
| `threadId` | The open conversation. Set it to open another one. |
| `send(text)` | Sends a message. With no conversation open, it starts one. |
| `newThread()`, `remove(threadId)` | Start a new conversation, or delete one for good. |
| `loadMore()`, `hasMore`, `isLoadingMore` | Load older messages, 20 at a time. |
| `status`, `error` | `idle`, `sending`, `streaming` or `error`, and what went wrong. |

`useChat` also reads the reply while the model writes it, a piece at a time. If you call `api.chat.messages` yourself, a reply's text stays empty until it is done. To get what is written so far, ask again with `streamArgs: { cursors: [] }`. After that, send back each stream's `streamId`, with its `end` as the `cursor`, to get only what is new.

To link to a conversation, pass its id: `useChat(api.chat, { threadId: () => route.query.thread as string })`.

## What a reply costs

1. `send` makes the same checks as a [metered action](/docs/build/ai/metered-actions#what-happens-on-each-call).
2. It reserves the estimate and saves the message, both or neither.
3. The model reads the last 20 messages and replies.
4. The person pays what the reply cost, and the rest of the estimate goes back. A failed reply costs nothing. Deleting the conversation while a reply is being written stops it, and charges the estimate.

Set the estimate for a long reply in a long conversation, because you pay whatever goes over it. In the example above, a full reply of 4,000 tokens from Claude Sonnet 5.6 costs 40 credits. That leaves 10 of the `50` for what the model reads, about 5,000 tokens. Raise the estimate if people send long messages, or if the chat [searches documents](/docs/build/ai/chat/knowledge-search).

A message can be up to 20,000 characters long.

## Check what people write

With `moderate: true`, each message is [checked](/docs/build/ai/content-safety) before the model sees it. No reply reads a message until its check passes.

A message that isn't allowed costs nothing. The page hides it and shows a failed reply in its place. It stays in the database, marked as failed.

::warning
The check covers what people write, not what the model answers. A message can also tell the model to ignore your instructions, so don't put secrets in them ([Prompt injection](/docs/build/ai/content-safety#guard-against-prompt-injection)).
::

## Who can read a conversation

Only the person who started a conversation can read it, and only while they are a member of the workspace it was started in. An administrator who [visits their account](/docs/build/auth/admin#visit-an-account) can read it, but can't send.

[Exporting an account's data](/docs/build/auth/accounts/data) includes its conversations. Deleting the account or the workspace deletes them.

## Chat the app pays for

For a help assistant, you may not want to charge people. With `billTo: 'app'`, the bill is yours:

```ts [backend/guide.ts]
import { backend } from './backend'
import { knowledge } from './knowledge'

export const { threads, messages, send, remove, reply } = backend.ai.chat({
  name: 'guide',
  billTo: 'app',
  model: 'openai/gpt-5-mini',
  instructions: 'You answer questions about this app, from its help articles only.',
  knowledge,
})
```

Anyone who is signed in can use it. Two [limits](/docs/ship/security/rate-limits) protect you: `ai` for each person, and `aiGlobal` for the whole app, 300 replies an hour unless you change it. Before you open it to everyone:

- Give each person a smaller share, with a limit of your own in `limit`.
- Ask for short replies in `instructions`, and limit their length with `maxOutputTokens`. Leave room for thinking: a reply that reaches the cap is cut off.
- Set a [spending limit at the gateway](/docs/build/ai/models/gateway#cap-what-the-gateway-spends).

## Test it

With `npx nuxt-backend dev` running, send a message and watch the reply appear. Reload in the middle: the reply goes on. Your balance drops by what it cost.

In your tests, a [stand-in model](/docs/test/functions) answers, so they need no key and no network.

## Related

- [Add knowledge search](/docs/build/ai/chat/knowledge-search): let the chat answer from your documents.
- [Stream a response](/docs/build/ai/streaming): one answer, without a conversation.
- [Check prompts and uploads](/docs/build/ai/content-safety): what `moderate` checks.
