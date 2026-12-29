<script setup lang="ts">
import { useScroll } from '@vueuse/core'
import { api } from '#backend/api'

/**
 * The writers' room's story helper: a chat whose replies arrive as they are
 * written, kept in threads (`backend.ai.chat`, backend/helper.ts). It reads
 * the workspace's notes (RoomLibrary) before each answer.
 */
const chat = useChat(api.helper)
const errorMessage = useRoomErrors()
const STARTERS = ['Plan a strip about an owl who opens a night school', 'Give my two pigeons a rival']

const draft = ref('')
const isBusy = computed(() => chat.status.value === 'sending' || chat.status.value === 'streaming')

async function send(text: string) {
  const message = text.trim()
  if (!message || isBusy.value) return
  draft.value = ''
  try {
    await chat.send(message)
  }
  catch {
    // `chat.error` says why. What was written stays, to send again.
    draft.value ||= message
  }
}

/** What the log says beside a message's own text: it is on its way, or why nothing more comes. */
function noteOn({ role, status, text }: { role: string, status: string, text: string }) {
  if (status === 'streaming') return text ? '' : 'Thinking…'
  if (status !== 'failed') return ''
  return role === 'user'
    ? 'The helper leaves this one unanswered, and it used no credits. Try other words.'
    : 'This answer stopped halfway, and used no credits. Send your message again.'
}

// The log follows the reply being written, unless the reader has scrolled up.
const log = useTemplateRef<HTMLElement>('log')
const { arrivedState } = useScroll(log, { offset: { bottom: 48 } })
watch(() => chat.messages.value.map(({ text }) => text.length).join(), () => {
  if (arrivedState.bottom) void nextTick(() => log.value?.scrollTo({ top: log.value.scrollHeight }))
}, { flush: 'pre' })
</script>

<template>
  <section
    aria-labelledby="helper-heading"
    class="room-chat"
  >
    <div class="flex w-full flex-wrap items-center gap-x-3 gap-y-2">
      <h2 id="helper-heading">
        Story helper
      </h2>
      <AiLabel />
      <button
        v-if="chat.threadId.value"
        type="button"
        class="ml-auto"
        @click="chat.newThread()"
      >
        New chat
      </button>
    </div>
    <div
      ref="log"
      class="room-log"
      role="log"
      aria-label="Your chat with the helper"
      :aria-busy="isBusy"
      tabindex="0"
    >
      <template v-if="chat.messages.value.length">
        <article
          v-for="message in chat.messages.value"
          :key="message.id"
          class="room-line"
          :data-role="message.role"
        >
          <strong class="sr-only">{{ message.role === 'user' ? 'You' : 'Helper' }}</strong>
          <p v-if="message.text">
            {{ message.text }}
          </p>
          <p
            v-if="noteOn(message)"
            class="muted"
            :class="{ 'motion-safe:animate-pulse': message.status === 'streaming' }"
          >
            {{ noteOn(message) }}
          </p>
        </article>
      </template>
      <div
        v-else
        class="room-start"
      >
        <p class="muted">
          Bring half an idea. The helper asks for the rest, one question at a time, and keeps to your notes.
        </p>
        <button
          v-for="starter in STARTERS"
          :key="starter"
          type="button"
          :disabled="isBusy"
          @click="send(starter)"
        >
          {{ starter }}
        </button>
      </div>
    </div>
    <p
      v-if="chat.error.value"
      role="alert"
    >
      {{ errorMessage(chat.error.value) }}
    </p>
    <form
      class="flex w-full items-end gap-2"
      @submit.prevent="send(draft)"
    >
      <label
        class="sr-only"
        for="helper-message"
      >Your message</label>
      <textarea
        id="helper-message"
        v-model="draft"
        class="min-w-0 flex-1"
        rows="2"
        maxlength="2000"
        placeholder="What is your strip about?"
        required
        @keydown.enter.exact="event => { if (!event.isComposing) { event.preventDefault(); send(draft) } }"
      />
      <button
        type="submit"
        class="primary"
        :disabled="isBusy"
      >
        Send
      </button>
    </form>
    <details v-if="chat.threads.value.length">
      <summary>Earlier chats</summary>
      <ul>
        <li
          v-for="thread in chat.threads.value"
          :key="thread.id"
        >
          <button
            type="button"
            class="room-thread"
            :aria-current="thread.id === chat.threadId.value ? 'true' : undefined"
            @click="chat.threadId.value = thread.id"
          >
            {{ thread.title }}
          </button>
          <button
            type="button"
            class="room-quiet"
            :aria-label="`Delete the chat: ${thread.title}`"
            @click="chat.remove(thread.id)"
          >
            Delete
          </button>
        </li>
      </ul>
    </details>
  </section>
</template>
