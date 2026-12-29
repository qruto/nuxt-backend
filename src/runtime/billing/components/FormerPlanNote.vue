<script setup lang="ts">
/** The note about a plan a former provider still bills, in the billing section and above the pricing table: its words, and the app's contact when that is a link. Nothing without words. */
defineOptions({ name: 'FormerPlanNote' })
defineProps<{ area: 'settings' | 'pricing', text: string | null, contact: string | null, contactText: string }>()
</script>

<template>
  <p
    v-if="text"
    v-bind="{ [`data-${area}`]: 'former' }"
  >
    {{ text }}
    <a
      v-if="contact"
      v-bind="{ [`data-${area}`]: 'former-contact' }"
      :href="contact"
    >{{ contactText }}</a>
  </p>
</template>
