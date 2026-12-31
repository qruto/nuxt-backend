<script setup lang="ts">
/**
 * Flags, and what they change. The rollout is a hundred lamps on the glass,
 * one for each of a hundred people, and a fader that lights them in a fixed
 * scattered order, so a wider rollout keeps everyone it had. Under it three
 * switches, one for each service the package can pause, and the screen says
 * what the app's users see.
 */
function scatter(index: number) {
  const hash = Math.imul(index + 1, 0x9E3779B1)
  const mixed = Math.imul(hash ^ (hash >>> 15), 0x85EBCA77)
  return (mixed ^ (mixed >>> 13)) >>> 0
}
const PEOPLE = 100
/** The place of each lamp in the order they light. */
const LAMPS = Array.from({ length: PEOPLE }, (_, index) => index)
  .sort((a, b) => scatter(a) - scatter(b))
  .reduce<number[]>((places, lamp, place) => (places[lamp] = place, places), [])
const share = ref(25)
const services = ref([
  { name: 'Sign-ups', icon: 'i-pixelarticons-user-plus', on: true },
  { name: 'Purchases', icon: 'i-pixelarticons-shopping-bag', on: true },
  { name: 'AI', icon: 'i-pixelarticons-sparkles', on: true },
])
const said = ref('')
</script>

<template>
  <HomeInstrumentShell :said="said">
    <div
      class="lcd lcd-hue grid content-between gap-7 p-6 sm:p-8"
      role="group"
      aria-label="What your users have"
    >
      <p class="flex flex-wrap items-end justify-between gap-x-6 gap-y-2">
        <span class="px text-3xl leading-none">The new editor</span>
        <span class="text-sm text-(--lcd-ink)"><span class="px me-1.5 text-5xl leading-[0.7] tabular-nums">{{ share }}</span>of {{ PEOPLE }} people</span>
      </p>
      <div
        class="grid grid-cols-20 gap-1.5 sm:gap-2"
        aria-hidden="true"
      >
        <span
          v-for="(place, lamp) in LAMPS"
          :key="lamp"
          class="aspect-square rounded-[3px] bg-(--c) transition-opacity duration-150"
          :class="{ 'opacity-15': place >= share }"
        />
      </div>
      <ul class="grid grid-cols-3 gap-2">
        <li
          v-for="service in services"
          :key="service.name"
          class="grid gap-1.5 text-xs text-(--lcd-ink) transition-opacity duration-150"
          :class="{ 'opacity-75': !service.on }"
        >
          <span class="px flex items-center gap-2 text-2xl leading-none"><UIcon
            :name="service.on ? service.icon : 'i-pixelarticons-moon'"
            class="size-4.5 shrink-0"
          />{{ service.on ? 'Open' : 'Paused' }}</span>{{ service.name }}
        </li>
      </ul>
    </div>
    <template #keys>
      <div class="bank grid-flow-row! grid-cols-3">
        <div class="col-span-3 px-5 py-3.5 sm:px-7">
          <input
            v-model.number="share"
            type="range"
            min="0"
            :max="PEOPLE"
            class="fader block"
            aria-label="How many people get the new editor"
            :aria-valuetext="`${share} of ${PEOPLE} people`"
            :style="{ '--level': share / PEOPLE }"
          >
        </div>
        <label
          v-for="service in services"
          :key="service.name"
          class="k flex-wrap gap-x-4! max-sm:h-auto! max-sm:flex-col max-sm:py-3 lg:max-xl:h-auto! lg:max-xl:flex-col lg:max-xl:py-3"
        >
          <input
            v-model="service.on"
            type="checkbox"
            role="switch"
            class="flip led-ok"
            @change="said = `${service.name}: ${service.on ? 'open' : 'paused'} for everyone.`"
          >{{ service.name }}
        </label>
      </div>
    </template>
  </HomeInstrumentShell>
</template>
