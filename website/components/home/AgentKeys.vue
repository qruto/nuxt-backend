<script setup lang="ts">
import { AGENT_PROVIDERS } from '~~/shared/agent-links'
import { HOME_AGENTS } from '~~/shared/home'

/**
 * The install by an agent: a key for each one the docs name, which opens it
 * with the install prompt typed in and sends nothing. The links are the
 * Installation page's (shared/agent-links.ts), each agent's first. The default
 * slot is for a key more, the one that copies the prompt for any other agent.
 * A phone has none of these apps, so there that key is all.
 */
const agents = HOME_AGENTS.map(({ name, icon }) => ({ name, icon, href: AGENT_PROVIDERS.find(provider => provider.agent === name)!.links[0]!.href }))
</script>

<template>
  <ul
    aria-label="Install with an agent"
    class="flex flex-wrap items-center gap-2 [--k-h:38px] [--k-px:13px] [--k-r:var(--r-sm)]"
  >
    <li
      v-for="agent in agents"
      :key="agent.name"
      class="pointer-coarse:hidden"
    >
      <a
        :href="agent.href"
        :aria-label="`Install with ${agent.name}`"
        class="k k-name"
      >
        <UIcon
          :name="agent.icon"
          class="size-4"
        />{{ agent.name }}
      </a>
    </li>
    <slot />
  </ul>
</template>
