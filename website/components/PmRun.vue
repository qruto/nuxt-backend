<script setup lang="ts">
import { RUNNERS } from '~~/shared/pm'

/**
 * The word that runs an installed binary in each package manager: `npx`,
 * `pnpm`, `yarn`, `bunx` and the rest (shared/pm.ts). All render and CSS shows the
 * one `html[data-pm]` names (app.css), so the reader's pick is right before
 * the page hydrates.
 */
</script>

<template>
  <span
    v-for="(runner, name) in RUNNERS"
    :key="name"
    :data-pm-variant="name"
  >{{ runner }}</span>
</template>
