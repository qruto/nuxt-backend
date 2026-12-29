<script setup lang="ts">
import AcceptInvitation from '../../../src/runtime/auth/components/workspaces/AcceptInvitation.vue'

const emit = defineEmits<{ continue: [] }>()
</script>

<template>
  <AcceptInvitation invitation-id="inv1">
    <template #ready="{ accept, invitation }">
      <button
        class="join"
        @click="accept()"
      >
        Join {{ invitation?.workspaceName }}
      </button>
    </template>
    <template #accepted="{ invitation }">
      <button
        class="continue"
        @click="emit('continue')"
      >
        Continue to {{ invitation?.workspaceName }}
      </button>
    </template>
  </AcceptInvitation>
</template>
