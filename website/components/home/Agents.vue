<script setup lang="ts">
import { HOME_AGENT_TOOLS } from '~~/shared/home'

/**
 * For coding agents: what the section is about, said to the person who has
 * one, beside a session on the glass that takes four requests and builds each
 * with the package. Under the words the prompt that hands an agent the install
 * (PromptLine.vue), and a key per agent that opens it there (AgentKeys.vue).
 * Below them, what the agent gets, each as one thing to look at: a tree of
 * skills, a question before a write, a page that turns into Markdown.
 */
</script>

<template>
  <section class="groove bay gap-(--space-item)">
    <div class="grid grid-cols-[minmax(0,1fr)] items-center gap-x-(--space-col) gap-y-(--space-head) lg:grid-cols-2 xl:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
      <div class="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-(--space-part)">
        <HomeSectionHead title="Say what to build, and your coding agent builds&nbsp;it">
          Claude Code, Codex, Cursor and Copilot <DocsLink
            to="/docs/start/agents"
            words="learn the package"
          />
          from this prompt. Then ask for a plan, an email or a paid AI answer in your own words: the agent writes the
          code and runs <code>doctor</code> to check it.
        </HomeSectionHead>

        <div class="grid grid-cols-[minmax(0,1fr)] gap-5">
          <HomePromptLine />
          <HomeAgentKeys class="pointer-coarse:hidden" />
        </div>
      </div>

      <LazyHomeAgentSession
        :hydrate-on-visible="{ rootMargin: '300px' }"
        class="stand"
      />
    </div>

    <ul class="grid gap-x-(--space-part) gap-y-(--space-item) lg:grid-cols-3">
      <li
        v-for="(tool, index) in HOME_AGENT_TOOLS"
        :key="tool.title"
        class="rise hue-green grid min-w-0 grid-cols-[minmax(0,1fr)] gap-(--space-part) lg:row-span-2 lg:grid-rows-subgrid"
      >
        <LazyHomeAgentSkills
          v-if="index === 0"
          :hydrate-on-visible="{ rootMargin: '300px' }"
          class="stand"
        />
        <LazyHomeAgentMcp
          v-else-if="index === 1"
          :hydrate-on-visible="{ rootMargin: '300px' }"
          class="stand"
        />
        <LazyHomeAgentDocs
          v-else
          :hydrate-on-visible="{ rootMargin: '300px' }"
          class="stand"
        />
        <HomeWords
          :to="tool.docs"
          :title="tool.title"
          :way="tool.key"
          class="text-xl"
        >
          {{ tool.body }}
        </HomeWords>
      </li>
    </ul>
  </section>
</template>
