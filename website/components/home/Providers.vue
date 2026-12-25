<script setup lang="ts">
import { HOME_PROVIDER_ROWS, HOME_PROVIDERS, inWords, inWordsCapitalized } from '~~/shared/home'

/**
 * The billing providers side by side: their nameplates on the metal, and
 * under them one screen with a row per question. What a provider does is
 * lit and what it does not is dark, so two compare across a row and one
 * reads down its column; the colour is the answer's, never the provider's.
 * The default has a lit band down its column, and the experimental ones
 * share one label. The answers are the capability matrix's, read from the
 * registry the server checks before it calls a provider, and every one is
 * said in words. On a phone each question stands over its answers; the
 * roles keep it a table to a screen reader.
 */
const COLUMNS = 'grid grid-cols-4 sm:grid-cols-[minmax(0,1.35fr)_repeat(4,minmax(0,1fr))]'
const experimental = HOME_PROVIDERS.filter(provider => !provider.standard).length
</script>

<template>
  <section class="mx-auto grid w-full max-w-(--ui-container) gap-10 px-4 py-16 sm:px-6 lg:px-8 lg:py-24">
    <HomeSectionHead title="Choose who sells for you.">
      {{ inWordsCapitalized(HOME_PROVIDERS.length) }} billing providers, each a merchant of record that sells in its
      own name and remits the sales tax. <code>BILLING_PROVIDER</code> picks one, and your code stays the same.
    </HomeSectionHead>

    <table
      role="table"
      class="unit grid gap-4 p-3 sm:p-5"
    >
      <caption class="sr-only">
        What each billing provider's adapter supports
      </caption>
      <thead
        role="rowgroup"
        class="block"
      >
        <tr
          role="row"
          class="sm:px-3"
          :class="COLUMNS"
        >
          <td
            role="cell"
            class="max-sm:hidden"
          />
          <th
            v-for="provider in HOME_PROVIDERS"
            :key="provider.id"
            role="columnheader"
            scope="col"
            class="grid content-start justify-items-start gap-2.5 px-1.5 pt-1 pb-2 text-start sm:px-4"
          >
            <UIcon
              :name="provider.icon"
              class="size-7 sm:size-9"
            />
            <span class="font-display text-sm leading-tight font-bold sm:text-lg lg:text-2xl [font-stretch:106%]">{{ provider.name }}</span>
            <span class="sr-only">{{ provider.standard ? 'the default' : 'experimental' }}</span>
          </th>
        </tr>
        <!-- One label for the default, and one for all the others. -->
        <tr
          role="row"
          aria-hidden="true"
          class="sm:px-3"
          :class="COLUMNS"
        >
          <td class="max-sm:hidden" />
          <td class="mx-1.5 border-t-2 border-(--ok-lit) pt-2 text-xs font-medium sm:mx-4 sm:text-sm">
            Default
          </td>
          <td
            :colspan="experimental"
            class="col-span-3 mx-1.5 border-t-2 border-(--edge-hi) pt-2 text-xs text-(--ink-dim) sm:mx-4 sm:text-sm"
          >
            Experimental
          </td>
        </tr>
      </thead>
      <tbody
        role="rowgroup"
        class="lcd grid p-1.5 sm:p-3"
      >
        <tr
          v-for="row in HOME_PROVIDER_ROWS"
          :key="row.name"
          role="row"
          class="border-(--ok-lit)/14 not-first:border-t"
          :class="COLUMNS"
        >
          <th
            role="rowheader"
            scope="row"
            class="self-center font-sans text-sm leading-snug font-medium text-(--lcd-ink) text-start text-pretty max-sm:col-span-4 max-sm:px-1.5 max-sm:pt-3 sm:px-2 lg:text-base"
          >
            {{ row.name }}
          </th>
          <td
            v-for="(cell, index) in row.cells"
            :key="cell.provider"
            role="cell"
            class="grid min-h-12 content-center px-1.5 py-2.5 sm:min-h-16 sm:px-4"
            :class="{ 'bg-(--ok-lit)/7': HOME_PROVIDERS[index]!.standard }"
          >
            <span
              class="px text-lg leading-[0.95] sm:text-xl lg:text-2xl"
              :class="{ 'opacity-45 [--px-glow:none]': !cell.supported }"
            >{{ cell.text }}</span>
          </td>
        </tr>
      </tbody>
    </table>

    <div class="flex flex-wrap items-center gap-x-6 gap-y-4">
      <Key to="/docs/build/billing/providers">
        Full matrix
      </Key>
      <p class="max-w-[72ch] text-sm text-(--ink-dim) text-pretty">
        This is what each adapter supports in code. {{ HOME_PROVIDERS.find(provider => provider.standard)!.name }} does everything in the docs. The
        other {{ inWords(experimental) }} are experimental, and the full matrix marks each answer that has not run on the
        provider's sandbox yet.
      </p>
    </div>
  </section>
</template>
