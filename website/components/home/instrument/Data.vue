<script setup lang="ts">
/**
 * Realtime data as a conversation on two people's screens. The reader writes
 * on either: the other says so while they type, and has the message a moment
 * after it is sent. Each field offers a line to send as it is.
 */
interface Message { by: 0 | 1, text: string }
const PEOPLE = ['Ada', 'Ben'] as const
const SCREENS = [0, 1] as const
const START: readonly Message[] = [
  { by: 1, text: 'The cover is up. Do you see it?' },
  { by: 0, text: 'It is here already.' },
  { by: 1, text: 'It came the moment I saved.' },
]
const OFFERS = [
  ['A new title?', 'More rain, please.', 'Then we ship it.'],
  ['Yes, go on.', 'Done. Look now.', 'Shipped!'],
] as const
/** The most a screen has room for. */
const ROOM = 5

const talk = ref<Message[]>([...START])
/** How much of the talk each screen has. */
const has = ref<[number, number]>([START.length, START.length])
const drafts = ref<[string, string]>(['', ''])
const sent = ref<[number, number]>([0, 0])
/** Whether Ben is writing on his own, on the way in. */
const opening = ref(false)
const said = ref('')
const { run } = useSequence()
const other = (screen: 0 | 1): 0 | 1 => screen ? 0 : 1
const offer = (screen: 0 | 1) => OFFERS[screen][sent.value[screen] % OFFERS[screen].length]!
const typing = (screen: 0 | 1) => drafts.value[screen] !== '' || (opening.value && screen === 1)
const shown = (screen: 0 | 1) => talk.value.slice(0, has.value[screen]).map((message, index) => ({ ...message, index })).slice(-ROOM)

function arrive() {
  has.value = [talk.value.length, talk.value.length]
}
/** A message on its writer's screen now, on the other as the change arrives. */
function send(by: 0 | 1) {
  const text = drafts.value[by].trim() || offer(by)
  drafts.value[by] = ''
  sent.value[by]++
  opening.value = false
  arrive()
  talk.value.push({ by, text })
  has.value[by]++
  run([[380, () => {
    arrive()
    said.value = `${PEOPLE[other(by)]} has it: ${text}`
  }]])
}

const root = useTemplateRef<HTMLElement>('root')
usePlayOnce(root, {
  blank: () => (has.value = [START.length - 1, START.length - 1]),
  play: () => {
    opening.value = true
    run([
      [900, () => {
        opening.value = false
        has.value = [START.length - 1, START.length]
      }],
      [1280, arrive],
    ])
  },
})
</script>

<template>
  <div
    ref="root"
    class="h-full"
  >
    <HomeInstrumentShell :said="said">
      <div class="grid gap-(--split) overflow-clip rounded-(--lcd-r) sm:grid-cols-2">
        <div
          v-for="screen in SCREENS"
          :key="screen"
          class="lcd lcd-hue grid grid-cols-[minmax(0,1fr)] grid-rows-[auto_1fr_auto] gap-5 rounded-none! p-4 pt-5"
          role="group"
          :aria-label="`${PEOPLE[screen]}'s screen`"
        >
          <p class="flex items-baseline justify-between gap-3 px-1">
            <span class="px text-3xl leading-none">{{ PEOPLE[screen] }}</span>
            <span class="text-xs text-(--lcd-ink)">{{ typing(other(screen)) ? `${PEOPLE[other(screen)]} is typing` : 'Online' }}</span>
          </p>
          <div class="flex min-h-36 flex-col sm:min-h-60 justify-end gap-2.5 overflow-hidden pb-1">
            <p
              v-for="message in shown(screen)"
              :key="message.index"
              class="power-on max-w-[90%] rounded-(--r) px-3 py-2 text-sm font-medium wrap-anywhere"
              :class="message.by === screen ? 'self-end rounded-ee-sm bg-linear-to-b from-(--go-hi) to-(--go-lo) text-(--go-ink)' : 'self-start rounded-es-sm bg-(--sink) text-(--lcd-ink)'"
            >
              {{ message.text }}
            </p>
          </div>
          <form
            class="slot flex h-12 items-center gap-2 ps-4 pe-1.5 focus-within:outline-2 focus-within:outline-(--c)"
            @submit.prevent="send(screen)"
          >
            <input
              v-model="drafts[screen]"
              type="text"
              maxlength="60"
              autocomplete="off"
              :aria-label="`Write as ${PEOPLE[screen]}`"
              class="min-w-0 flex-1 bg-transparent text-base text-(--lcd-ink) caret-(--c) outline-none placeholder:text-(--lcd-ink) placeholder:opacity-75 sm:text-sm"
              :placeholder="offer(screen)"
            >
            <button
              type="submit"
              class="k k-lcd w-(--k-h) shrink-0 px-0! [--k-h:34px]"
              :aria-label="`Send as ${PEOPLE[screen]}`"
            >
              <UIcon
                name="i-pixelarticons-arrow-up"
                class="size-4.5"
              />
            </button>
          </form>
        </div>
      </div>
    </HomeInstrumentShell>
  </div>
</template>
