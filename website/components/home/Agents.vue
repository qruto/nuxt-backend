<script setup lang="ts">
import { AGENT_FILES_COMMAND, HOME_AGENT_TOOLS } from '~~/shared/home'

/**
 * What a coding agent gets from the package, a plate each: the skills, the
 * developer MCP server and these docs, with the command that writes the
 * agent files into an app milled above them.
 */
</script>

<template>
  <section class="mx-auto grid w-full max-w-(--ui-container) gap-8 px-4 py-12 sm:px-6 lg:px-8">
    <div class="grid max-w-[62ch] justify-items-start gap-3">
      <p class="stamp">
        For coding agents
      </p>
      <EngravedTitle
        text="Your agent knows the way."
        class="font-display text-3xl font-bold [font-stretch:112%] sm:text-4xl"
      />
      <p class="engr-lt text-pretty">
        The package tells a coding agent its rules and names, and gives it the tools to check its own work.
        One command writes the skills, an <code>AGENTS.md</code> section and the MCP server into your app.
      </p>
      <HomeCommandSlot
        :command="AGENT_FILES_COMMAND"
        name="agent files command"
        class="mt-2"
      />
    </div>

    <ul class="grid gap-4 lg:grid-cols-3">
      <li
        v-for="tool in HOME_AGENT_TOOLS"
        :key="tool.title"
        class="plaque grid grid-rows-[auto_1fr_auto] gap-3 p-6"
      >
        <h3 class="font-display text-lg font-bold [font-stretch:112%]">
          {{ tool.title }}
        </h3>
        <p class="text-sm text-(--ink-dim) text-pretty">
          {{ tool.body }}
        </p>
        <Key
          :to="tool.link.to"
          size="xs"
          class="justify-self-start"
        >
          {{ tool.link.label }}
        </Key>
      </li>
    </ul>
  </section>
</template>
