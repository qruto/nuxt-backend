<script setup lang="ts">
import { AGENT_PROMPT } from '~~/shared/agent-prompt'
import { GROUP_HUES, HOME_CAPABILITIES } from '~~/shared/home'
import { CAPABILITY_ICONS } from '~~/shared/pixels'
import { SITE } from '~~/shared/site'

/**
 * The first screen is a screen, and it says three things, each a group of
 * its own with wide glass around it: the title across the whole glass, with
 * the capabilities coming on one light at a time in the corner its first line
 * leaves free, each in the colour of its group (Capabilities.vue) and the
 * colours mixed; the install line across the glass, with the key that copies
 * it, and under it the same install by the reader's agent (AgentKeys.vue); and
 * at the foot what the package brings and what it is, in a measure
 * that makes two lines of one length of it, with the page's one GO key and
 * the playground's beside them. The install line is written for the package
 * manager picked in the header (PmMenu.vue). Every size is a share of the
 * glass, so the corner stays free at any width. Nothing here is live:
 * the homepage never loads the backend client (test/docs/homepage.test.ts),
 * and its playground key prefetches on intent.
 *
 * Scrolled away, the screen steps back into the dark (`recede`).
 */
const [first, second] = SITE.title.split(', ')
</script>

<template>
  <section class="mx-auto w-full max-w-(--ui-container) px-(--gutter) pt-5 pb-10 lg:pt-8">
    <div class="lcd lcd-cast recede px-6 py-10 [--lcd-r:32px] [--lcd-rim:8px] sm:p-12 sm:[--lcd-rim:10px] lg:px-18 lg:pt-20 lg:pb-16">
      <div
        class="dots absolute inset-0 [mask:linear-gradient(200deg,#000,transparent_62%)]"
        aria-hidden="true"
      />
      <div class="@container relative grid gap-11 sm:gap-14 lg:gap-16">
        <div class="relative grid gap-9">
          <h1 class="px-big power-on text-[19.6cqw] leading-[0.8] uppercase sm:text-[13.9cqw]">
            <span class="px block">{{ first }},</span>
            <span class="px block">{{ second }}</span>
          </h1>
          <ul
            class="grid grid-cols-12 gap-[2.4cqw] sm:absolute sm:end-0 sm:top-[1.3cqw] sm:grid-cols-6 sm:gap-x-[1.7cqw] sm:gap-y-[1.3cqw]"
            aria-hidden="true"
          >
            <li
              v-for="(entry, index) in HOME_CAPABILITIES"
              :key="entry.capability"
              class="power-on"
              :class="GROUP_HUES[entry.group]"
              :style="{ '--on': `${0.5 + index * 0.09}s` }"
            >
              <HomePixels
                :icon="CAPABILITY_ICONS[entry.capability]!"
                class="w-full sm:w-[3.7cqw]"
              />
            </li>
          </ul>
        </div>

        <div class="grid gap-5">
          <HomeCommandLine
            :command="SITE.install"
            name="install command"
            class="text-[7.8cqw] sm:text-[4.6cqw]"
            large
          />
          <div class="flex flex-wrap items-center gap-x-5 gap-y-3">
            <p class="text-(--lcd-ink) sm:text-lg">
              Or let your agent install it
            </p>
            <HomeAgentKeys>
              <li>
                <CopyKey
                  :text="AGENT_PROMPT"
                  name="prompt"
                  label="Copy the prompt"
                />
              </li>
            </HomeAgentKeys>
          </div>
        </div>

        <div class="grid items-center gap-x-10 gap-y-8 @5xl:grid-cols-[minmax(0,1fr)_auto]">
          <ul class="series gap-y-1! text-(--lcd-ink) sm:text-lg @3xl:max-w-[44rem]">
            <li
              v-for="name in SITE.names"
              :key="name"
            >
              {{ name }}
            </li>
          </ul>
          <div class="flex flex-wrap items-center gap-3 max-sm:*:grow">
            <Key
              to="/docs/start/quickstart"
              signal="go"
              class="[--k-h:50px] [--k-px:24px] [--k-r:var(--r)]"
            >
              Get started
            </Key>
            <Key
              to="/playground"
              prefetch-on="interaction"
              class="[--k-h:50px] [--k-px:20px] [--k-r:var(--r)]"
            >
              Open the playground
            </Key>
          </div>
        </div>
      </div>
    </div>
  </section>
</template>
