<script setup lang="ts">
import { AGENT_PROMPT } from '~~/shared/agent-prompt'
import { AGENT_FILES_COMMAND, HOME_AGENT_TOOLS, HOME_AGENTS } from '~~/shared/home'

/**
 * For coding agents: the prompt that hands one the install, beside a session
 * on the glass in which an agent builds a feature with the package. Under
 * them, what the agent gets, each shown as what it is: a tree of skills, a
 * tool that asks before it writes, a page that turns into Markdown.
 */
</script>

<template>
  <section class="groove mx-auto grid w-full max-w-(--ui-container) gap-12 px-4 py-16 sm:px-6 lg:gap-14 lg:px-8 lg:py-24">
    <div class="grid items-center gap-12 lg:grid-cols-2 xl:grid-cols-[minmax(0,5fr)_minmax(0,6fr)] xl:gap-14">
      <div class="grid gap-8">
        <HomeSectionHead title="Your agent knows the way.">
          Hand it the install. It learns the package's rules and names, and checks its own work.
        </HomeSectionHead>

        <div class="grid gap-4">
          <div class="slot flex items-start gap-4 p-(--gap) ps-5 [--gap:8px] [--k-h:40px] [--slot-r:18px]">
            <p class="min-w-0 py-3 font-mono text-xs leading-relaxed text-(--ink-dim) wrap-anywhere sm:text-sm">
              {{ AGENT_PROMPT }}
            </p>
            <CopyKey
              :text="AGENT_PROMPT"
              name="prompt"
              class="ms-auto"
            />
          </div>
          <ul class="flex flex-wrap items-center gap-x-5 gap-y-2 px-1">
            <li
              v-for="agent in HOME_AGENTS"
              :key="agent.name"
              class="flex items-center gap-2 text-sm font-semibold"
            >
              <UIcon
                :name="agent.icon"
                class="size-5"
              />{{ agent.name }}
            </li>
          </ul>
        </div>
      </div>

      <LazyHomeAgentSession :hydrate-on-visible="{ rootMargin: '300px' }" />
    </div>

    <ul class="ridge lg:grid-cols-3">
      <li
        v-for="(tool, index) in HOME_AGENT_TOOLS"
        :key="tool.title"
        class="grid min-w-0 grid-cols-[minmax(0,1fr)] grid-rows-[1fr_auto] p-(--gap) [--gap:8px]"
      >
        <LazyHomeAgentSkills
          v-if="index === 0"
          :hydrate-on-visible="{ rootMargin: '300px' }"
        />
        <LazyHomeAgentMcp
          v-else-if="index === 1"
          :hydrate-on-visible="{ rootMargin: '300px' }"
        />
        <LazyHomeAgentDocs
          v-else
          :hydrate-on-visible="{ rootMargin: '300px' }"
        />
        <div class="grid content-start justify-items-start gap-3 px-4 pt-9 pb-6">
          <h3 class="emb-sm font-display text-xl leading-tight font-bold [font-stretch:112%]">
            {{ tool.title }}
          </h3>
          <p class="text-(--ink-dim) text-pretty">
            {{ tool.body }}
          </p>
          <DocsLink
            :to="tool.link.to"
            :about="tool.link.label"
            class="mt-2"
          />
        </div>
      </li>
    </ul>

    <div class="flex flex-wrap items-center gap-x-6 gap-y-3">
      <p class="text-(--ink-dim)">
        Have the package already? Add all of it with
      </p>
      <HomeCommandLine
        :command="AGENT_FILES_COMMAND"
        name="agent files command"
      />
    </div>
  </section>
</template>
