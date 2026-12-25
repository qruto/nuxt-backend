<script setup lang="ts">
import { AGENT_PROMPT } from '~~/shared/agent-prompt'
import { consoleSummary, CONSOLE_RUNS } from '~~/shared/console'
import { AGENT_FILES_COMMAND, HOME_AGENT_TOOLS, HOME_AGENTS } from '~~/shared/home'

/**
 * For coding agents: the prompt that hands one the install, beside a session
 * on the glass, in which the agent answers a question with the package's own
 * tool instead of a guess. The tool's answer is a light per check, a line
 * per capability, so the one that needs a person stands out; the checks are
 * the console's (shared/console.ts), which a test holds to what the doctor
 * prints. Under them, what the agent gets: a plate each, with its parts by
 * name.
 */
const findings = CONSOLE_RUNS.map(run => ({ label: run.label, summary: consoleSummary(run.lines).split(':')[0]!, lines: run.lines, clean: run.lines.every(line => line.status === 'pass') }))
const { state, copy } = useCopy()
const LABEL = { idle: 'Copy the prompt', copied: 'Copied', failed: 'Not copied' } as const
const ICON = { idle: 'i-lucide-copy', copied: 'i-lucide-check', failed: 'i-lucide-x' } as const
</script>

<template>
  <section class="mx-auto grid w-full max-w-(--ui-container) gap-12 px-4 py-16 sm:px-6 lg:gap-14 lg:px-8 lg:py-24">
    <div class="grid items-center gap-12 lg:grid-cols-2 xl:grid-cols-[minmax(0,5fr)_minmax(0,6fr)] xl:gap-14">
      <div class="grid gap-8">
        <HomeSectionHead title="Your agent knows the way.">
          Hand the install to your coding agent. It learns the package's rules and names, and checks its own
          work before it says it is done.
        </HomeSectionHead>

        <div class="grid gap-4">
          <p class="slot p-5 font-mono text-xs leading-relaxed text-(--ink-dim) wrap-anywhere sm:text-sm">
            {{ AGENT_PROMPT }}
          </p>
          <div class="flex flex-wrap items-center gap-x-6 gap-y-4">
            <Key
              :signal="state === 'failed' ? 'err' : undefined"
              @click="copy(AGENT_PROMPT)"
            >
              <UIcon
                :name="ICON[state]"
                class="size-4"
              />
              <span role="status">{{ LABEL[state] }}</span>
            </Key>
            <ul class="flex flex-wrap items-center gap-x-4 gap-y-2">
              <li
                v-for="agent in HOME_AGENTS"
                :key="agent.name"
                class="flex items-center gap-2 text-sm font-semibold"
              >
                <UIcon
                  :name="agent.icon"
                  class="size-5"
                /><span class="lg:max-xl:sr-only">{{ agent.name }}</span>
              </li>
            </ul>
          </div>
        </div>
      </div>

      <div class="p-[7px]">
        <Lcd
          label="An agent session"
          class="lcd-cast content-start gap-7 p-6 sm:p-8"
        >
          <p class="px text-[clamp(1.6rem,3.4vw,2.6rem)] leading-none text-balance">
            &gt; Is my app ready to deploy?
          </p>
          <div class="grid gap-3.5">
            <p class="lcd-row">
              <span class="px text-xl leading-none">doctor</span>
              <span class="text-xs text-(--lcd-ink)">nuxt-backend MCP</span>
            </p>
            <ul class="grid gap-2.5">
              <li
                v-for="finding in findings"
                :key="finding.label"
                class="grid grid-cols-[6.5rem_minmax(0,1fr)] items-center gap-x-3 gap-y-1 sm:grid-cols-[6.5rem_9.75rem_minmax(0,1fr)]"
              >
                <span class="px text-xl leading-none">{{ finding.label }}</span>
                <span
                  class="flex flex-wrap gap-[3px]"
                  aria-hidden="true"
                >
                  <span
                    v-for="line in finding.lines"
                    :key="line.id"
                    class="pxled"
                    :class="line.status === 'pass' ? 'led-ok' : 'led-warn'"
                  />
                </span>
                <span
                  class="text-xs leading-snug max-sm:col-start-2"
                  :class="finding.clean ? 'text-(--lcd-ink)' : 'text-(--warn-lit)'"
                >{{ finding.summary }}</span>
              </li>
            </ul>
          </div>
          <p class="max-w-[52ch] font-sans text-base leading-relaxed text-(--lcd-ink)">
            Almost. Billing charges for an upgrade at the next renewal. Do you want it charged at once?
          </p>
        </Lcd>
      </div>
    </div>

    <ul class="grid gap-6 lg:grid-cols-3 xl:gap-8">
      <li
        v-for="tool in HOME_AGENT_TOOLS"
        :key="tool.title"
        class="plaque grid content-between gap-6 p-5 lg:row-span-2 lg:grid-rows-subgrid"
      >
        <div class="grid content-start justify-items-start gap-2 px-1 pt-1">
          <h3 class="emb-sm font-display text-xl leading-tight font-bold [font-stretch:112%]">
            {{ tool.title }}
          </h3>
          <p class="text-(--ink-dim) text-pretty">
            {{ tool.body }}
          </p>
          <NuxtLink
            :to="tool.link.to"
            class="text-(--ok) underline-offset-4 hover:underline"
          >
            {{ tool.link.label }}
          </NuxtLink>
        </div>
        <dl class="slot grid content-start gap-x-4 gap-y-3 p-4 text-xs [--slot-r:14px]">
          <div
            v-for="list in tool.parts"
            :key="list.label"
            class="grid gap-1.5"
          >
            <dt class="text-(--ink-dim)">
              {{ list.label }}
            </dt>
            <dd class="flex flex-wrap gap-x-3.5 gap-y-1.5 font-mono font-semibold">
              <span
                v-for="part in list.items"
                :key="part"
              >{{ part }}</span>
            </dd>
          </div>
        </dl>
      </li>
    </ul>

    <div class="flex flex-wrap items-center gap-x-6 gap-y-3">
      <p class="text-(--ink-dim)">
        An app that has the package already gets all of it with
      </p>
      <HomeCommandSlot
        :command="AGENT_FILES_COMMAND"
        name="agent files command"
      />
    </div>
  </section>
</template>
