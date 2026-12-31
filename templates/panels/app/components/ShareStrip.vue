<script setup lang="ts">
// The share link of a finished strip: turn it on, make a new one, or turn
// it off. The link is shown once, when it is made.
const props = defineProps<{ stripId: string }>()
const { shared, url, enable, revoke, isPending, error } = useShareLink('strips', () => props.stripId)
</script>

<template>
  <section aria-labelledby="share-heading">
    <h2 id="share-heading">
      Share
    </h2>
    <p v-if="url">
      Anyone with this link can read the strip: <code>{{ url }}</code>
    </p>
    <div class="row">
      <button
        type="button"
        :aria-disabled="isPending || undefined"
        @click="isPending || enable()"
      >
        {{ shared ? 'Make a new link' : 'Turn on a link' }}
      </button>
      <button
        v-if="shared"
        type="button"
        :aria-disabled="isPending || undefined"
        @click="isPending || revoke()"
      >
        Turn the link off
      </button>
    </div>
    <p
      v-if="error"
      role="alert"
    >
      {{ error.message }}
    </p>
  </section>
</template>
