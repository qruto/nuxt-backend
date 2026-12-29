<script setup lang="ts">
/** The way out of the site: the repository, as its mark alone. */
const { github } = useAppConfig()
</script>

<template>
  <NuxtLink
    v-if="github"
    :to="github.url"
    target="_blank"
    aria-label="GitHub"
    class="grid size-9 place-items-center rounded-full text-(--ink-dim) transition-colors hover:text-(--ink) focus-visible:outline-2 focus-visible:outline-(--focus)"
  >
    <UIcon
      name="i-simple-icons-github"
      class="size-5"
    />
  </NuxtLink>
</template>
