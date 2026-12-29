<script setup lang="ts">
import { HOME_PROVIDER_ROWS, HOME_PROVIDERS, inWordsCapitalized } from '~~/shared/home'

/**
 * The billing providers side by side: their marks, each a cap in its maker's
 * own colour set in a socket, over one screen with a row per question. Caps
 * and answers stand centred in the same four columns, on one sheet of glass
 * with a lit rim, and a line of light that dies away at its ends parts the
 * rows. What a provider does is lit and what it does not is dark, so
 * two compare across a row and one reads down its column; the four stand on
 * one level. The answers are the capability matrix's, read from the
 * registry the server checks before it calls a provider, and every one is
 * said in words. On a phone each question stands over its answers; the
 * roles keep it a table to a screen reader.
 */
const COLUMNS = 'grid grid-cols-4 sm:grid-cols-[minmax(0,1.2fr)_repeat(4,minmax(0,1fr))]'
/** Each maker's own ground and ink: Polar's is black on white or the reverse. */
const BRAND: Record<string, string> = {
  polar: '[--cap:light-dark(#26292b,#f1f4f2)] text-[light-dark(#fff,#0b0d0c)]',
  stripe: '[--cap:#635bff] text-white',
  dodo: '[--cap:#c6fe1e] text-[#0d0d0d]',
  creem: '[--cap:#ffbe98] text-[#1a0f08]',
}
const standard = HOME_PROVIDERS.find(provider => provider.standard)!.name
const others = HOME_PROVIDERS.filter(provider => !provider.standard).map(provider => provider.name)
</script>

<template>
  <section class="groove bay">
    <HomeSectionHead title="Pick your billing provider.">
      {{ inWordsCapitalized(HOME_PROVIDERS.length) }} merchants of record: each sells in its own name and remits the
      sales tax. Choose with <code>BILLING_PROVIDER</code>. Your code stays the same.
    </HomeSectionHead>

    <div class="grid gap-(--space-part)">
      <table
        role="table"
        class="rise lcd grid gap-4 p-5 sm:gap-8 sm:p-10"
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
              class="grid content-start justify-items-center gap-4 text-center sm:gap-5"
            >
              <span
                class="cap mt-1 size-12 [--cap-r:var(--r)] sm:size-18 sm:[--cap-r:18px]"
                :class="BRAND[provider.id]"
              ><UIcon
                :name="provider.icon"
                class="size-7 sm:size-10"
              /></span>
              <span class="font-display text-xs leading-tight font-bold text-(--lcd-ink) sm:text-base lg:text-xl [font-stretch:104%]">{{ provider.name }}</span>
            </th>
          </tr>
        </thead>
        <tbody
          role="rowgroup"
          class="grid"
        >
          <tr
            v-for="row in HOME_PROVIDER_ROWS"
            :key="row.name"
            role="row"
            class="bg-[linear-gradient(90deg,transparent,color-mix(in_srgb,var(--ok-lit)_26%,transparent)_18%_82%,transparent)] bg-[length:100%_1px] bg-no-repeat last:*:pb-0"
            :class="COLUMNS"
          >
            <th
              role="rowheader"
              scope="row"
              class="self-center font-sans text-sm leading-snug font-medium text-(--lcd-ink) text-start text-pretty max-sm:col-span-4 max-sm:pt-3 max-sm:text-center lg:text-base"
            >
              {{ row.name }}
            </th>
            <td
              v-for="cell in row.cells"
              :key="cell.provider"
              role="cell"
              class="grid min-h-12 content-center px-1 py-2.5 text-center sm:min-h-16"
            >
              <span
                class="px text-lg leading-[0.95] sm:text-xl lg:text-2xl"
                :class="{ 'opacity-85 [--px-glow:none]': !cell.supported }"
              >{{ cell.text }}</span>
            </td>
          </tr>
        </tbody>
      </table>

      <div class="grid items-center gap-x-8 gap-y-4 sm:grid-cols-[minmax(0,1fr)_auto]">
        <p class="max-w-[80ch] text-sm text-(--ink-dim) text-pretty">
          This is what each adapter supports in code. {{ standard }} is the default.
          {{ others.slice(0, -1).join(', ') }} and {{ others.at(-1) }} are experimental.
        </p>
        <DocsLink
          to="/docs/build/billing/providers"
          about="billing providers"
        />
      </div>
    </div>
  </section>
</template>
