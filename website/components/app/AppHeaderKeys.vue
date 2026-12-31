<script setup lang="ts">
/**
 * The two places of the site: the docs and the playground, whose lamp is lit
 * from the first paint and stays as it is, unless the playground's deployment
 * is found not to answer: then it is red. Lettering on the plate (`k-flat`), not keys: they lead somewhere, a
 * key does something. The one the reader is in, anywhere in its section, is
 * sunk in the plate (`aria-current`), as the docs' tab and page under it are. The playground prefetches on intent (hover,
 * focus, touch), not as soon as it is shown: its chunks carry the backend
 * client, which a page that does not use it never downloads
 * (modules/deferred-backend-client).
 */
const route = useRoute()
const status = usePlaygroundStatus()

const within = (prefix: string) => route.path === prefix || route.path.startsWith(`${prefix}/`)
const current = (active: boolean) => active ? { 'aria-current': 'true' as const } : {}

const LED = { live: 'ok', down: 'err', unknown: 'ok' } as const
const SPOKEN = { live: ', live', down: ', unreachable', unknown: '' } as const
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
      v-bind="current(within('/docs'))"
    >
      Docs
    </Key>
    <Key
      to="/playground"
      size="nav"
      class="k-flat"
      prefetch-on="interaction"
      v-bind="current(within('/playground'))"
    >
      <Led :tone="LED[status]" />
      Playground<span class="sr-only">{{ SPOKEN[status] }}</span>
    </Key>
  </nav>
</template>
