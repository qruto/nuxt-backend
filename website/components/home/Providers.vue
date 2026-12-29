<script setup lang="ts">
import { HOME_PROVIDERS, HOME_PROVIDER_ROWS, inWordsCapitalized } from '~~/shared/home'
import { COPY_ICONS } from '~~/shared/pixels'

/**
 * The billing providers as a choice: a key for each, under the screen they
 * change, as in every block with a choice. A key is all the frame a mark has:
 * at rest it is of the metal, and the one that is down takes its maker's own
 * colour. The screen says the one thing a choice changes, a variable. Under it
 * a lamp for each thing the provider's adapter supports, lit or dark, and said
 * in words to a screen reader, and a book that opens the picked provider's
 * page (Manual.vue). The answers are the capability matrix's, read
 * from the registry the server checks before it calls a provider; the docs
 * have the matrix whole.
 */
/** Each maker's own colour and the ink on it: Polar's is black on white or the reverse. */
const BRAND: Record<string, string> = {
  polar: '[--k-face-down:light-dark(#26292b,#f1f4f2)] [--k-ink-down:light-dark(#fff,#0b0d0c)]',
  stripe: '[--k-face-down:#635bff] [--k-ink-down:#fff]',
  dodo: '[--k-face-down:#c6fe1e] [--k-ink-down:#0d0d0d]',
  creem: '[--k-face-down:#ffbe98] [--k-ink-down:#1a0f08]',
}
const id = ref(HOME_PROVIDERS[0]!.id)
const picked = computed(() => HOME_PROVIDERS.find(provider => provider.id === id.value)!)
const lamps = computed(() => HOME_PROVIDER_ROWS.map(row => ({ short: row.short, ...row.cells.find(cell => cell.provider === id.value)! })))
</script>

<template>
  <section class="groove bay">
    <div class="grid grid-cols-[minmax(0,1fr)] items-center gap-x-(--space-col) gap-y-(--space-head) lg:grid-cols-2 xl:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
      <HomeSectionHead title="Pick your billing provider">
        <DocsLink
          to="/docs/build/billing/providers"
          :words="`${inWordsCapitalized(HOME_PROVIDERS.length)} merchants of record`"
        />:
        each sells in its own name and remits the sales tax. One variable picks yours. Your code stays the same.
      </HomeSectionHead>

      <div class="rise socket">
        <div
          class="lcd grid gap-9 p-6 pt-7 sm:p-9"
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
        <fieldset class="bank grid-flow-row! min-w-0 grid-cols-2 [--bank-h:92px] sm:grid-cols-4 sm:[--bank-h:108px]">
          <legend class="sr-only">
            Billing provider
          </legend>
          <label
            v-for="provider in HOME_PROVIDERS"
            :key="provider.id"
            class="k k-name has-focus-visible:outline-2 has-focus-visible:-outline-offset-4 has-focus-visible:outline-(--focus)"
            :class="[BRAND[provider.id], { 'k-down': provider.id === id }]"
          >
            <input
              v-model="id"
              type="radio"
              name="provider"
              class="sr-only"
              :value="provider.id"
            >
            <UIcon
              :name="provider.icon"
              class="size-8 sm:size-9"
            />{{ provider.name }}
          </label>
        </fieldset>
      </div>
    </div>
  </section>
</template>
