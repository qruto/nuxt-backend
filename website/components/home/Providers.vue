<script setup lang="ts">
import { HOME_PROVIDERS, HOME_PROVIDER_ROWS, inWordsCapitalized } from '~~/shared/home'
import { COPY_ICONS } from '~~/shared/pixels'

/**
 * The billing providers as a choice: four marks, each a cap in its maker's
 * own colour, over the one thing a choice changes, a variable. Under it a
 * lamp for each thing the provider's adapter supports, lit or dark, and said
 * in words to a screen reader, and a book that opens the picked provider's
 * page (Manual.vue). The answers are the capability matrix's, read
 * from the registry the server checks before it calls a provider; the docs
 * have the matrix whole.
 */
/** Each maker's own ground and ink: Polar's is black on white or the reverse. */
const BRAND: Record<string, string> = {
  polar: '[--cap:light-dark(#26292b,#f1f4f2)] text-[light-dark(#fff,#0b0d0c)]',
  stripe: '[--cap:#635bff] text-white',
  dodo: '[--cap:#c6fe1e] text-[#0d0d0d]',
  creem: '[--cap:#ffbe98] text-[#1a0f08]',
}
const id = ref(HOME_PROVIDERS[0]!.id)
const picked = computed(() => HOME_PROVIDERS.find(provider => provider.id === id.value)!)
const lamps = computed(() => HOME_PROVIDER_ROWS.map(row => ({ short: row.short, ...row.cells.find(cell => cell.provider === id.value)! })))
</script>

<template>
  <section class="groove bay">
    <div class="grid grid-cols-[minmax(0,1fr)] items-center gap-(--space-item) lg:grid-cols-2 xl:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
      <HomeSectionHead title="Pick your billing provider">
        <DocsLink
          to="/docs/build/billing/providers"
          :words="`${inWordsCapitalized(HOME_PROVIDERS.length)} merchants of record`"
        />:
        each sells in its own name and remits the sales tax. One variable picks yours. Your code stays the same.
      </HomeSectionHead>

      <div class="rise lcd p-2">
        <fieldset class="grid min-w-0 grid-cols-4 gap-1">
          <legend class="sr-only">
            Billing provider
          </legend>
          <label
            v-for="provider in HOME_PROVIDERS"
            :key="provider.id"
            class="grid cursor-pointer content-start justify-items-center gap-3 rounded-[18px] px-1 pt-5 pb-4 text-center has-focus-visible:outline-2 has-focus-visible:-outline-offset-2 has-focus-visible:outline-(--c)"
            :class="provider.id === id ? 'bg-(--sink) shadow-(--slot)' : 'hover:bg-(--sink)/50'"
          >
            <input
              v-model="id"
              type="radio"
              name="provider"
              class="sr-only"
              :value="provider.id"
            >
            <span
              class="cap size-12 [--cap-r:var(--r)] sm:size-16 sm:[--cap-r:16px]"
              :class="BRAND[provider.id]"
            ><UIcon
              :name="provider.icon"
              class="size-7 sm:size-9"
            /></span>
            <span class="px text-lg leading-[0.9] sm:text-xl">{{ provider.name }}</span>
          </label>
        </fieldset>
        <div
          class="grid gap-9 p-5 pt-9 sm:p-7 sm:pt-11"
          role="status"
        >
          <p class="grid gap-3">
            <span class="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 font-mono text-sm text-(--lcd-ink)">BILLING_PROVIDER=<span>{{ picked.standard ? 'Default' : 'Experimental' }}</span></span>
            <span class="px px-big text-[clamp(5rem,10vw,8.5rem)] leading-[0.76]">{{ picked.id }}</span>
          </p>
          <div class="flex items-end justify-between gap-6">
            <ul class="flex flex-wrap gap-x-6 gap-y-3">
              <li
                v-for="lamp in lamps"
                :key="lamp.short"
                class="flex items-center gap-2 text-sm text-(--lcd-ink)"
              >
                <HomePixels
                  :icon="lamp.supported ? COPY_ICONS.copied : COPY_ICONS.failed"
                  class="size-3.5"
                  :class="{ 'opacity-45': !lamp.supported }"
                /><span>{{ lamp.short }}<span class="sr-only">: {{ lamp.text }}</span></span>
              </li>
            </ul>
            <HomeManual
              :to="`/docs/build/billing/providers/${picked.id}`"
              :about="picked.name"
            />
          </div>
        </div>
      </div>
    </div>
  </section>
</template>
