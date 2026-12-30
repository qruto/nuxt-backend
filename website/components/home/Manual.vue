<script setup lang="ts">
import type { HomeKey } from '~~/shared/home'

/**
 * The key on a screen that leads on from what the screen shows, moulded of
 * its glass: it follows the choice made there, and says what the reader does
 * on the page it opens (`way`).
 */
const props = defineProps<{ to: string, way: HomeKey }>()
</script>

<template>
  <NuxtLink
    :to="props.to"
    prefetch-on="interaction"
    class="k k-name w-fit shrink-0 [--k-h:42px] focus-visible:outline-(--c)!"
  >
    <UIcon
      :name="props.way.icon"
      class="size-4"
    />{{ props.way.label }}
  </NuxtLink>
</template>
