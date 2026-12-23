<script setup lang="ts">
import { HOME_FILES, HOME_FUNCTIONS } from '~~/shared/home'

/**
 * The wiring: the one file of the backend an app edits, as the starter has
 * it, and who writes each of the others. The code is the block's slot: a
 * fence `pnpm docs:lookups` writes into content/index.md from
 * templates/starter/backend/backend.ts, coloured as the page is built, so
 * no highlighter loads here.
 */
</script>

<template>
  <section class="mx-auto grid w-full max-w-(--ui-container) gap-8 px-4 py-12 sm:px-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] lg:gap-12 lg:px-8">
    <div class="grid content-start gap-6">
      <div class="grid gap-3">
        <p class="stamp">
          backend/backend.ts
        </p>
        <EngravedTitle
          text="One file wires it all."
          class="font-display text-3xl font-bold [font-stretch:112%] sm:text-4xl"
        />
        <p class="engr-lt text-pretty">
          One line deploys the package's {{ HOME_FUNCTIONS }} public functions, and your pages call each as
          <code class="whitespace-nowrap">api.backend.&lt;name&gt;</code>. Billing and AI turn on when you
          add their key to <code>defineBackend</code>.
        </p>
      </div>

      <dl class="slot grid gap-4 p-5">
        <div
          v-for="group in HOME_FILES"
          :key="group.owner"
          class="grid gap-1.5"
        >
          <dt class="stamp">
            {{ group.owner }}
          </dt>
          <dd class="flex flex-wrap gap-x-4 gap-y-1 font-mono text-sm">
            <span
              v-for="file in group.files"
              :key="file"
            >{{ file }}</span>
          </dd>
          <dd class="text-sm text-(--ink-dim) text-pretty">
            {{ group.what }}
          </dd>
        </div>
      </dl>

      <Key
        to="/docs/reference/configuration/project-files"
        class="justify-self-start"
      >
        Project files
      </Key>
    </div>

    <div class="plaque min-w-0 self-start p-3 sm:p-4 [&_pre]:text-xs [&>div]:my-0">
      <slot />
    </div>
  </section>
</template>
