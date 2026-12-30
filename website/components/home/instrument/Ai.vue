<script setup lang="ts">
/**
 * AI inside a page of someone's app: a note, and three things a model can do
 * to it. Press one and the call goes through the package's four checks,
 * then the answer streams over the note, word by word, and the person's
 * credits pay for it.
 */
const NOTE = 'The rain stops at four. Every light on the rack is green, and the night shift is having tea.'
const ACTIONS = [
  { name: 'Shorten', icon: 'i-pixelarticons-scissors', answer: 'Dry by four. All green. Tea time.' },
  { name: 'In French', icon: 'i-pixelarticons-languages', answer: 'La pluie cesse à quatre heures. Tous les voyants sont verts, et l\'équipe de nuit prend le thé.' },
  { name: 'Name it', icon: 'i-pixelarticons-text-start-t', answer: 'Tea at four, and every light green' },
] as const
const CHECKS = ['Person', 'Rate', 'Budget', 'Credits'] as const
const COST = 2
const words = (text: string) => text.split(' ')
const longest = [NOTE, ...ACTIONS.map(action => action.answer)].reduce((a, b) => a.length > b.length ? a : b)

const at = ref<number>()
const before = ref(NOTE)
const passed = ref(0)
const shown = ref(0)
const credits = ref(118)
const said = ref('')
const busy = ref(false)
const { run } = useSequence()
const answer = computed(() => at.value === undefined ? '' : ACTIONS[at.value]!.answer)
/** The answer as far as it has streamed, and what is still under it. */
const fresh = computed(() => words(answer.value).slice(0, shown.value).join(' '))
const old = computed(() => busy.value || at.value === undefined ? words(before.value).slice(shown.value).join(' ') : '')

function ask(index: number, announce = true) {
  before.value = at.value === undefined ? NOTE : answer.value
  at.value = index
  passed.value = 0
  shown.value = 0
  busy.value = true
  said.value = ''
  const reply = words(ACTIONS[index]!.answer)
  const start = 260 + CHECKS.length * 170
  run([
    ...CHECKS.map((_, check) => [260 + check * 170, () => (passed.value = check + 1)] as const),
    ...reply.map((_, word) => [start + word * 95, () => (shown.value = word + 1)] as const),
    [start + reply.length * 95 + 120, () => {
      busy.value = false
      credits.value -= COST
      if (announce) said.value = `${ACTIONS[index]!.answer} ${COST} credits charged, ${credits.value} left.`
    }],
  ])
}

const root = useTemplateRef<HTMLElement>('root')
usePlayOnce(root, { blank: () => {}, play: () => ask(0, false) })
</script>

<template>
  <div
    ref="root"
    class="h-full"
  >
    <HomeInstrumentShell :said="said">
      <Lcd
        label="A note, and what AI does to it"
        class="lcd-hue grid-rows-[auto_1fr_auto] gap-7! p-6! sm:p-8!"
      >
        <!-- The gates a call goes through, before any model hears of it. -->
        <ol class="grid grid-cols-4 gap-2 text-xs text-(--lcd-ink) sm:text-sm">
          <li
            v-for="(check, index) in CHECKS"
            :key="check"
            class="grid gap-2"
          >
            <span
              class="slot h-2.5 [--slot-r:3px]"
              :class="{ 'bg-(--c)!': index < passed || !busy }"
            />{{ check }}
          </li>
        </ol>
        <div class="grid content-center text-[clamp(2rem,3.5vw,3.1rem)] leading-[0.98] *:[grid-area:1/1]">
          <p>
            <span class="px">{{ fresh }}</span><span
              v-if="busy"
              class="caret"
              aria-hidden="true"
            />{{ ' ' }}<span
              class="px"
              :class="{ 'opacity-40 [--px-glow:none]': busy }"
            >{{ old }}</span>
          </p>
          <!-- The longest answer keeps the screen its size. -->
          <p
            class="px invisible"
            aria-hidden="true"
          >
            {{ longest }} {{ longest.slice(0, 24) }}
          </p>
        </div>
        <p class="flex items-baseline justify-between gap-4">
          <span class="px text-xl leading-none">{{ busy ? `${COST} credits held` : at === undefined ? 'Your user\'s note' : `${ACTIONS[at]!.name}: ${COST} credits` }}</span>
          <span class="text-sm text-(--lcd-ink) tabular-nums">{{ credits }} left</span>
        </p>
      </Lcd>
      <template #keys>
        <div class="bank">
          <Key
            v-for="(action, index) in ACTIONS"
            :key="action.name"
            :pressed="busy && at === index"
            :disabled="busy && at !== index"
            @click="ask(index)"
          >
            <UIcon
              :name="action.icon"
              class="size-4 max-sm:hidden"
            />{{ action.name }}
          </Key>
        </div>
      </template>
    </HomeInstrumentShell>
  </div>
</template>
