<script setup lang="ts">
import { HOME_PROVIDERS, HOME_PROVIDER_ROWS, inWordsCapitalized } from '~~/shared/home'
import { COPY_ICONS } from '~~/shared/pixels'

/**
 * The billing providers as a choice: the one variable that makes it, and
 * under it what each provider's adapter supports, a column for each. The
 * picked one's column is lit from its mark to its foot, and what it does is
 * said in words at the end of every row. A key for each stands under the
 * screen, its mark before its name; a maker's own colour is left out, since
 * the keys are of the screen's. The answers are the capability matrix's, read
 * from the registry the server checks before it calls a provider; the docs
 * have the matrix whole, and the key on the glass opens the page of the one
 * picked (Manual.vue).
 */
const id = ref(HOME_PROVIDERS[0]!.id)
const picked = computed(() => HOME_PROVIDERS.find(provider => provider.id === id.value)!)
</script>

<template>
  <section class="groove bay">
    <div class="grid grid-cols-[minmax(0,1fr)] items-center gap-x-(--space-col) gap-y-(--space-head) lg:grid-cols-2 xl:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
      <HomeSectionHead title="Pick your billing provider">
        <DocsLink
          to="/docs/build/billing/providers"
          :words="`${inWordsCapitalized(HOME_PROVIDERS.length)} merchants of record`"
        />
        sell for you and pay the sales tax. One variable picks yours, and your code stays the same.
      </HomeSectionHead>

      <div class="stand socket socket-line @container">
        <div class="lcd grid grid-cols-[minmax(0,1fr)] gap-6 p-5 pt-7 sm:p-8">
          <p
            class="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-2"
            role="status"
          >
            <span class="px text-[clamp(1.5rem,3.1vw,2.3rem)] leading-none"><span class="opacity-60">BILLING_PROVIDER=</span>{{ picked.id }}</span>
            <span class="text-sm text-(--lcd-ink)">{{ picked.standard ? 'Default' : 'Experimental' }}</span>
          </p>
          <table class="w-full table-fixed border-separate border-spacing-0 text-sm text-(--lcd-ink)">
            <caption class="sr-only">
              What each provider supports
            </caption>
            <colgroup>
              <col>
              <col
                v-for="provider in HOME_PROVIDERS"
                :key="provider.id"
                class="w-9 sm:w-11"
              >
              <col class="w-24 max-sm:hidden sm:w-28">
            </colgroup>
            <thead>
              <tr>
                <td />
                <th
                  v-for="provider in HOME_PROVIDERS"
                  :key="provider.id"
                  scope="col"
                  class="h-11 rounded-t-(--r-sm) transition-colors duration-200"
                  :class="provider.id === id ? 'bg-(--sink) text-(--ok-lit)' : 'opacity-55'"
                >
                  <UIcon
                    :name="provider.icon"
                    class="mx-auto block size-4.5"
                  /><span class="sr-only">{{ provider.name }}</span>
                </th>
                <td class="max-sm:hidden" />
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="(row, index) in HOME_PROVIDER_ROWS"
                :key="row.name"
              >
                <th
                  scope="row"
                  class="pe-2 text-start leading-tight font-normal"
                >
                  {{ row.short }}
                </th>
                <td
                  v-for="cell in row.cells"
                  :key="cell.provider"
                  class="h-9 transition-colors duration-200"
                  :class="[cell.provider === id ? 'bg-(--sink)' : 'opacity-55', { 'rounded-b-(--r-sm)': index === HOME_PROVIDER_ROWS.length - 1 }]"
                >
                  <HomePixels
                    v-if="cell.supported"
                    :icon="COPY_ICONS.copied"
                    class="mx-auto block size-4"
                  />
                  <span
                    v-else
                    class="mx-auto block h-0.5 w-2 bg-(--ok-lit) opacity-45"
                    aria-hidden="true"
                  />
                  <span class="sr-only">{{ cell.text }}</span>
                </td>
                <td
                  class="ps-3 text-end text-[13px] leading-tight max-sm:hidden"
                  aria-hidden="true"
                >
                  {{ row.cells.find(cell => cell.provider === id)!.text }}
                </td>
              </tr>
            </tbody>
          </table>
          <HomeManual
            :to="`/docs/build/billing/providers/${picked.id}`"
            :way="{ label: `Set up ${picked.name}`, icon: 'i-pixelarticons-credit-card' }"
          />
        </div>
        <fieldset class="bank grid-flow-row! min-w-0 grid-cols-2 @min-[39rem]:grid-cols-4">
          <legend class="sr-only">
            Billing provider
          </legend>
          <label
            v-for="provider in HOME_PROVIDERS"
            :key="provider.id"
            class="k k-name has-focus-visible:outline-2 has-focus-visible:-outline-offset-4 has-focus-visible:outline-current"
            :class="{ 'k-down': provider.id === id }"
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
              class="size-4.5"
            />{{ provider.name }}
          </label>
        </fieldset>
      </div>
    </div>
  </section>
</template>
