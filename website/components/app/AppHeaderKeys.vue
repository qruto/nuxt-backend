<script setup lang="ts">
import { PLAYGROUND_PAGE } from '~~/shared/page-keys'

/**
 * The two places the header names: the docs, and the page that sets up the
 * playground on the reader's own machine. Lettering on the plate
 * (`k-flat`), not keys: they lead somewhere, a key does something. The one
 * the reader is in is sunk in the plate (`aria-current`), as the docs' tab and
 * page under it are: the playground's on its page, the docs' anywhere else in
 * them.
 */
const route = useRoute()

const inPlayground = computed(() => route.path.replace(/\/$/, '') === PLAYGROUND_PAGE)
const inDocs = computed(() => /^\/docs(?:\/|$)/.test(route.path) && !inPlayground.value)
const current = (active: boolean) => active ? { 'aria-current': 'true' as const } : {}
</script>

<template>
  <nav
    aria-label="Site"
    class="flex items-center gap-1"
  >
    <Key
      to="/docs/start"
      size="nav"
      class="k-flat"
      v-bind="current(inDocs)"
    >
      Docs
    </Key>
    <Key
      :to="PLAYGROUND_PAGE"
      size="nav"
      class="k-flat"
      v-bind="current(inPlayground)"
    >
      Playground
    </Key>
  </nav>
</template>
