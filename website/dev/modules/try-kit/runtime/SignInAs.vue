<script setup lang="ts">
import { computed, ref } from 'vue'
import { reloadNuxtApp } from '#imports'

/**
 * One click signs in as a persona (dev only, `pnpm try`): the owner, the
 * member or the admin. It is the ordinary sign-in by code, from this
 * browser, with the code read for you. Open on the sign-in page; a key
 * beside the review notes' on every other.
 */
const props = defineProps<{
  personas: { key: string, label: string, name: string, email: string }[]
  /** The dev server's code endpoint. */
  endpoint: string
  /** Whether the page is the sign-in page. */
  onLogin: () => boolean
  /** Where to go once signed in. */
  destination: () => string
}>()

const toggled = ref<boolean | null>(null)
const open = computed(() => toggled.value ?? props.onLogin())
const pending = ref<string | null>(null)
const error = ref('')

async function signInAs(email: string) {
  if (pending.value) return
  pending.value = email
  error.value = ''
  try {
    // The session before ends, so the account's list of sessions stays short.
    await $fetch('/api/auth/sign-out', { method: 'POST', body: {} }).catch(() => {})
    const since = Date.now()
    await $fetch('/api/auth/email-otp/send-verification-otp', { method: 'POST', body: { email, type: 'sign-in' } })
    const { code } = await $fetch<{ code: string }>(props.endpoint, { method: 'POST', body: { email, since } })
    await $fetch('/api/auth/sign-in/email-otp', { method: 'POST', body: { email, otp: code } })
    reloadNuxtApp({ path: props.destination(), force: true })
  }
  catch (cause) {
    const { data, message } = cause as { data?: { message?: string }, message?: string }
    error.value = data?.message ?? message ?? String(cause)
    pending.value = null
  }
}
</script>

<template>
  <div
    class="trn trn-people"
    data-sign-in-as
  >
    <button
      type="button"
      class="trn-button"
      :aria-expanded="open"
      aria-controls="trn-people"
      @click="toggled = !open"
    >
      Sign in as
    </button>
    <div
      v-if="open"
      id="trn-people"
      class="trn-row"
      role="group"
      aria-label="Sign in as"
    >
      <button
        v-for="persona in personas"
        :key="persona.key"
        type="button"
        class="trn-button"
        :title="`${persona.name}, ${persona.email}`"
        :aria-disabled="pending ? 'true' : undefined"
        @click="signInAs(persona.email)"
      >
        {{ pending === persona.email ? 'Signing in…' : persona.key }}
      </button>
    </div>
    <span
      role="status"
      class="trn-status"
    >{{ error }}</span>
  </div>
</template>
