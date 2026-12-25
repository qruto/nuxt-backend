<script setup lang="ts">
// Docus 5.15.0's AppHeaderCenter (test/docs/docus-copies.test.ts pins the
// source), changed: the search is the header's one screen, a prompt on the
// glass, so it never reads as one more key.
</script>

<template>
  <UContentSearchButton
    :collapsed="false"
    label="Search the docs"
    class="lcd h-9 w-full cursor-pointer gap-2.5 px-3 [--lcd-r:9px] hover:brightness-110"
    :ui="{
      leadingIcon: 'size-4 text-(--c,var(--ok-lit))',
      label: 'px text-[17px]',
      trailing: 'gap-1 [&_kbd]:bg-transparent [&_kbd]:font-mono [&_kbd]:text-(--lcd-ink) [&_kbd]:shadow-none [&_kbd]:ring-current/25',
    }"
  />
</template>
