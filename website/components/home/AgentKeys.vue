<script setup lang="ts">
import { AGENT_PROVIDERS } from '~~/shared/agent-links'
import { HOME_AGENTS } from '~~/shared/home'

/**
 * The install by an agent: a key for each one the docs name, which opens it
 * with the install prompt typed in and sends nothing. The links are the
 * Installation page's (shared/agent-links.ts), each agent's first. The prompt
 * itself is beside them, in a well with the key that copies it for any other
 * agent (PromptLine.vue). A phone or a tablet has none of these apps, so there
 * the well is all.
 */
const agents = HOME_AGENTS.map(({ name, icon }) => ({ name, icon, href: AGENT_PROVIDERS.find(provider => provider.agent === name)!.links[0]!.href }))
</script>

<template>
  <ul
    aria-label="Install with an agent"
    class="flex flex-wrap items-center gap-2 [--k-h:38px] in-[.lcd]:gap-3 [--k-px:13px] [--k-r:var(--r-sm)]"
  >
    <li
      v-for="agent in agents"
      :key="agent.name"
    >
      <a
        :href="agent.href"
        :aria-label="`Install with ${agent.name}`"
        class="k tracking-normal! normal-case! [--k-fs:13px] in-[.lcd]:k-lcd"
      >
        <UIcon
          :name="agent.icon"
          class="size-4"
        />{{ agent.name }}
      </a>
    </li>
  </ul>
</template>
