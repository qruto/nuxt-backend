<script setup lang="ts">
/**
 * An answer paid for in credits: send the prompt in the composer, the words
 * stream onto the screen, and the credits are taken when they end. The
 * composer then holds the next prompt.
 */
const CHAT = [
  { prompt: 'Caption the last panel.', answer: 'The rain stops. Every light on the server rack is green, and for once nobody is on call.' },
  { prompt: 'Name the episode.', answer: 'The night the pager stayed quiet.' },
].map(turn => ({ ...turn, words: turn.answer.split(' ') }))
const COST = 2
const at = ref(0)
const turn = computed(() => CHAT[at.value]!)
const next = computed(() => CHAT[(at.value + 1) % CHAT.length]!)
const shown = ref(CHAT[0]!.words.length)
const said = ref('')
const { run } = useSequence()
const done = computed(() => shown.value >= turn.value.words.length)

function stream(announce: boolean) {
  const { words, answer } = turn.value
  shown.value = 0
  said.value = ''
  run([
    ...words.map((_, index) => [450 + index * 110, () => (shown.value = index + 1)] as const),
    [500 + words.length * 110, () => {
      if (announce) said.value = `${answer} ${COST} credits charged.`
    }],
  ])
}
function send() {
  at.value = (at.value + 1) % CHAT.length
  stream(true)
}

const root = useTemplateRef<HTMLElement>('root')
usePlayOnce(root, { blank: () => (shown.value = 0), play: () => stream(false) })
</script>

<template>
  <div
    ref="root"
    class="h-full"
  >
    <HomeInstrumentShell :said="said">
      <Lcd
        label="AI"
        class="lcd-warn content-between gap-6"
      >
        <p class="px text-xl leading-none">
          &gt; {{ turn.prompt }}
        </p>
        <p class="min-h-32 text-[clamp(1.7rem,3vw,2.4rem)] leading-[1.02]">
          <span
            v-for="(word, index) in turn.words"
            :key="`${at}-${index}`"
            class="px"
            :class="{ invisible: index >= shown }"
          >{{ word }}{{ ' ' }}</span>
        </p>
        <p class="lcd-row">
          <span class="pxled" />
          <span class="px text-xl leading-none">{{ done ? `${COST} credits charged` : `${COST} credits held` }}</span>
        </p>
      </Lcd>
      <template #keys>
        <div class="slot slot-pill flex w-full items-center gap-3 py-1.5 ps-5 pe-1.5">
          <span
            class="min-w-0 flex-1 truncate"
            :class="{ 'text-(--ink-dim)': !done }"
          >{{ done ? next.prompt : 'Answering' }}</span>
          <Key
            class="w-10 px-0! [--k-r:999px]"
            :aria-label="`Send: ${next.prompt}`"
            :loading="!done"
            @click="send"
          >
            <UIcon
              v-if="done"
              name="i-lucide-arrow-up"
              class="size-4.5"
            />
          </Key>
        </div>
      </template>
    </HomeInstrumentShell>
  </div>
</template>
