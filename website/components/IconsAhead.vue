<script setup lang="ts">
/**
 * Icons that first show after a press, in a menu or in the search: drawn here
 * with the page, hidden, so their styles are in the page's own. An icon the
 * page has not had yet brings a style sheet with it, and for a new sheet the
 * browser lays the whole page out again, in the very frame the menu should
 * open in: in Safari a fifth of a second on the homepage.
 * It goes inside the control that opens them.
 */
defineProps<{ names: (string | undefined)[] }>()
</script>

<template>
  <span hidden>
    <template
      v-for="name in new Set(names)"
      :key="name"
    >
      <UIcon
        v-if="name"
        :name="name"
      />
    </template>
  </span>
</template>
