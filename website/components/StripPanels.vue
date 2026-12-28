<script setup lang="ts">
// A strip's panels, read as a comic is: three in a row, one under the other
// on a narrow screen. While the strip is not finished, the frames still to
// come stand empty, so the page keeps its place as each panel lands.
const props = defineProps<{ panels: Array<{ caption: string, url: string | null }>, unfinished?: boolean }>()
const empty = computed(() => (props.unfinished ? Math.max(0, 3 - props.panels.length) : 0))
</script>

<template>
  <div class="panels">
    <figure
      v-for="(panel, index) in panels"
      :key="index"
    >
      <img
        v-if="panel.url"
        class="frame"
        :src="panel.url"
        :alt="panel.caption"
      >
      <figcaption>{{ panel.caption }}</figcaption>
    </figure>
    <span
      v-for="frame in empty"
      :key="`empty-${frame}`"
      class="frame"
    />
  </div>
</template>
