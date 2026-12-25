<script setup lang="ts">
/**
 * Delivery: the letter as its reader gets it, on paper in both themes, and
 * the three stops it passes under it. One light travels with it, and the
 * last stop postmarks it.
 */
const ADDRESS = { delivered: 'ada@example.com', bounced: 'nobody@example.com' } as const
const outcome = ref<keyof typeof ADDRESS>('delivered')
const stop = ref(2)
const said = ref('')
const { run } = useSequence()
const stops = computed(() => ['Queued', 'Sent', outcome.value === 'bounced' ? 'Bounced' : 'Delivered'])
const failed = computed(() => outcome.value === 'bounced' && stop.value === 2)

function send(to: keyof typeof ADDRESS, announce = true) {
  outcome.value = to
  stop.value = 0
  said.value = ''
  run([
    [700, () => (stop.value = 1)],
    [1700, () => {
      stop.value = 2
      if (announce) said.value = `The email to ${ADDRESS[to]} ${to === 'bounced' ? 'bounced' : 'was delivered'}.`
    }],
  ])
}

const root = useTemplateRef<HTMLElement>('root')
usePlayOnce(root, { blank: () => (stop.value = 0), play: () => send('delivered', false) })
</script>

<template>
  <div
    ref="root"
    class="h-full"
  >
    <HomeInstrumentShell :said="said">
      <div
        class="grid content-between gap-7"
        role="group"
        aria-label="Email delivery"
      >
        <div class="scheme-light relative grid gap-5 rounded-lg bg-(--surface-hi) p-6 text-(--ink) shadow-(--elev-3) sm:p-8">
          <dl class="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-sm">
            <dt class="text-(--ink-dim)">
              From
            </dt>
            <dd>Panels, hello@example.com</dd>
            <dt class="text-(--ink-dim)">
              To
            </dt>
            <dd class="wrap-anywhere">
              {{ ADDRESS[outcome] }}
            </dd>
          </dl>
          <div class="grid gap-2">
            <p class="font-display text-2xl font-bold [font-stretch:112%]">
              Your strip is ready
            </p>
            <p class="max-w-[44ch]">
              Every panel of Rain on glass is drawn. Read it through before you share the link.
            </p>
          </div>
          <span
            class="-rotate-8 justify-self-end rounded-md border-3 px-3 py-1.5 font-display text-lg font-bold transition-[opacity,scale] duration-200 sm:absolute sm:end-8 sm:top-8"
            :class="[failed ? 'border-(--err) text-(--err)' : 'border-(--ok) text-(--ok)', stop === 2 ? 'opacity-100' : 'scale-140 opacity-0']"
            aria-hidden="true"
          >{{ stops[2] }}</span>
          <p class="border-t border-(--edge-hi) pt-3 text-xs text-(--ink-dim)">
            You get this because you follow your strips. Unsubscribe with one click.
          </p>
        </div>
        <ol class="relative flex items-center gap-3 px-1 text-sm">
          <li
            v-for="(name, index) in stops"
            :key="index"
            class="flex items-center gap-2.5"
            :class="[index ? 'flex-1' : '', index === stop ? 'font-semibold' : 'text-(--ink-dim)']"
          >
            <span
              v-if="index"
              class="me-0.5 h-0.5 flex-1 rounded-full bg-(--edge-hi)"
              aria-hidden="true"
            ><span
              class="block h-full origin-left rounded-full bg-(--ink-dim) transition-[scale] duration-500"
              :class="index <= stop ? '' : 'scale-x-0'"
            /></span>
            <Led :tone="index === stop ? failed ? 'err' : 'ok' : 'off'" />{{ name }}
          </li>
        </ol>
      </div>
      <template #keys>
        <span class="text-sm text-(--ink-dim)">Send it to</span>
        <Key
          v-for="(address, key) in ADDRESS"
          :key="key"
          size="nav"
          code
          :pressed="outcome === key"
          @click="send(key)"
        >
          <UIcon
            name="i-lucide-send"
            class="size-3.5"
          />{{ address }}
        </Key>
      </template>
    </HomeInstrumentShell>
  </div>
</template>
