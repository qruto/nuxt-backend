<script setup lang="ts">
import { HOME_PROVIDER_ROWS, HOME_PROVIDERS, inWordsCapitalized } from '~~/shared/home'

/**
 * The billing providers: a few rows of the capability matrix, read from the
 * registry the server checks before it calls a provider. Every cell says
 * its answer in words; its light, which a phone leaves out, repeats it. The
 * full matrix, one key away, also marks what has not run on a sandbox yet.
 */
</script>

<template>
  <section class="mx-auto grid w-full max-w-(--ui-container) gap-8 px-4 py-12 sm:px-6 lg:px-8">
    <div class="grid max-w-[62ch] gap-3">
      <p class="flex items-center gap-3">
        <span class="stamp">{{ inWordsCapitalized(HOME_PROVIDERS.length) }} billing providers</span>
        <span class="flex items-center gap-2">
          <Led tone="warn" />
          <span class="stamp">Experimental</span>
        </span>
      </p>
      <EngravedTitle
        text="Choose who sells for you."
        class="font-display text-3xl font-bold [font-stretch:112%] sm:text-4xl"
      />
      <p class="engr-lt text-pretty">
        Each is a merchant of record: the seller in its own name, who collects and remits the sales tax.
        <code>BILLING_PROVIDER</code> picks one, and your code stays the same. Where a provider cannot do
        something, the interface hides the control and the server refuses the call.
      </p>
    </div>

    <div class="plaque p-2 sm:p-4">
      <table class="slot w-full border-separate border-spacing-0 text-xs sm:table-fixed sm:text-sm">
        <caption class="sr-only">
          What each billing provider's adapter supports
        </caption>
        <thead>
          <tr>
            <td class="p-1.5 sm:w-[24%] sm:p-4" />
            <th
              v-for="provider in HOME_PROVIDERS"
              :key="provider.id"
              scope="col"
              class="px-1 py-2 text-start align-bottom font-display text-[0.6875rem] font-bold sm:p-4 sm:text-base sm:[font-stretch:112%]"
            >
              {{ provider.name }}
            </th>
          </tr>
        </thead>
        <tbody>
          <tr
            v-for="row in HOME_PROVIDER_ROWS"
            :key="row.name"
          >
            <th
              scope="row"
              class="border-t border-(--seam) px-1.5 py-2 text-start align-top font-medium sm:px-4 sm:py-3"
            >
              {{ row.name }}
            </th>
            <td
              v-for="cell in row.cells"
              :key="cell.provider"
              class="border-t border-(--seam) px-1 py-2 align-top text-(--ink-dim) sm:px-4 sm:py-3"
            >
              <span class="flex items-baseline gap-2">
                <Led
                  :tone="cell.supported ? 'ok' : 'off'"
                  class="max-sm:hidden"
                />
                {{ cell.text }}
              </span>
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <div class="flex flex-wrap items-center gap-x-6 gap-y-4">
      <Key to="/docs/build/billing/providers">
        Full matrix
      </Key>
      <p class="max-w-[62ch] text-sm text-(--ink-dim) text-pretty">
        The table is what each adapter supports in code. The full matrix has every row, and marks each cell
        that has not run on the provider's sandbox yet.
      </p>
    </div>
  </section>
</template>
