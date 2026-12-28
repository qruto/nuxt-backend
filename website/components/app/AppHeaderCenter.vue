<script setup lang="ts">
// Docus 5.15.0's AppHeaderCenter (test/docs/docus-copies.test.ts pins the
// source), changed: the search is the header's one well, since it is where a
// reader writes, as tall as the keys beside it. It deepens a little under the
// pointer and stays where it is.
</script>

<template>
  <UContentSearchButton
    :collapsed="false"
    label="Search the docs"
    class="search-field slot h-[34px] w-full cursor-pointer gap-2.5 px-3 text-(--ink-dim) [--slot-r:10px] hover:text-(--ink)"
    :ui="{
      leadingIcon: 'size-4 text-current',
      label: 'text-sm',
      trailing: 'gap-1',
    }"
  />
</template>
