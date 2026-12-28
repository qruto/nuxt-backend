<script setup lang="ts">
/**
 * One email, three readers. The screen is the letter as the picked reader
 * gets it, in their language and the app's own brand, with the key that sends
 * it; the keys under it are the readers, each with where their copy is, live.
 * One of them bounces. The unsubscribe link in the letter works, and the
 * next send skips whoever pressed it.
 */
const READERS = [
  { name: 'Ada', address: 'ada@example.com', language: 'English', end: 'Delivered', subject: 'Your strip is ready', body: 'Every panel of Rain on glass is drawn. Read it through before you share the link.', open: 'Read it', why: 'You get this because you follow your strips.', leave: 'Unsubscribe' },
  { name: 'Léa', address: 'lea@example.com', language: 'French', end: 'Delivered', subject: 'Votre planche est prête', body: 'Toutes les cases de Pluie sur la vitre sont dessinées. Relisez-la avant de partager le lien.', open: 'La lire', why: 'Vous recevez cet e-mail car vous suivez vos planches.', leave: 'Se désabonner' },
  { name: 'Kai', address: 'kai@example.org', language: 'German', end: 'Bounced', subject: 'Dein Strip ist fertig', body: 'Alle Bilder von Regen am Fenster sind gezeichnet. Lies ihn durch, bevor du den Link teilst.', open: 'Lesen', why: 'Du bekommst das, weil du deinen Strips folgst.', leave: 'Abbestellen' },
] as const
const LANG = { English: 'en', French: 'fr', German: 'de' } as const
/** How far a copy is: queued, sent, at its end. */
const END = 2
const at = ref(0)
const reader = computed(() => READERS[at.value]!)
const stops = ref<number[]>(READERS.map(() => END))
const left = ref<boolean[]>(READERS.map(() => false))
const said = ref('')
const { run } = useSequence()
const moving = computed(() => stops.value.some((stop, index) => stop < END && !left.value[index]))

const status = (index: number) => left.value[index] ? 'Unsubscribed' : ['Queued', 'Sent', READERS[index]!.end][stops.value[index]!]!
const tone = (index: number) => left.value[index] ? 'off' : stops.value[index]! < END ? 'warn' : READERS[index]!.end === 'Bounced' ? 'err' : 'ok'

function send(announce = true) {
  said.value = ''
  stops.value = READERS.map(() => 0)
  run([
    ...READERS.flatMap((_, index) => [
      [500 + index * 260, () => (stops.value[index] = 1)] as const,
      [1500 + index * 420, () => (stops.value[index] = END)] as const,
    ]).sort(([a], [b]) => a - b),
    [2500, () => {
      if (announce) said.value = READERS.map(({ name }, index) => `${name}: ${status(index)}`).join('. ')
    }],
  ])
}
function leave() {
  left.value[at.value] = !left.value[at.value]
  said.value = left.value[at.value] ? `${reader.value.name} is unsubscribed.` : `${reader.value.name} is back on the list.`
}

const root = useTemplateRef<HTMLElement>('root')
usePlayOnce(root, { blank: () => (stops.value = READERS.map(() => 0)), play: () => send(false) })
</script>

<template>
  <div
    ref="root"
    class="h-full"
  >
    <HomeInstrumentShell :said="said">
      <div
        class="lcd lcd-hue grid grid-rows-[auto_1fr_auto] gap-6 p-6 sm:p-8"
        role="group"
        aria-label="The email"
      >
        <p class="flex items-center gap-3">
          <UIcon
            name="i-lucide-cloud-rain"
            class="size-6"
          /><span class="px text-3xl leading-none">Panels</span>
          <Key
            size="xs"
            class="ms-auto"
            :loading="moving"
            @click="send()"
          >
            <UIcon
              v-if="!moving"
              name="i-lucide-send"
              class="size-3.5"
            />Send
          </Key>
        </p>
        <div
          class="grid content-center justify-items-start gap-4"
          :lang="LANG[reader.language]"
        >
          <p class="px text-[clamp(2rem,3.4vw,3rem)] leading-[0.9] text-balance">
            {{ reader.subject }}
          </p>
          <p class="max-w-[48ch] text-(--lcd-ink) text-pretty">
            {{ reader.body }}
          </p>
          <span class="k k-go normal-case! tracking-normal! [--k-fs:14px] [--k-h:38px] font-sans!">{{ reader.open }}</span>
        </div>
        <p
          class="text-xs leading-relaxed text-(--lcd-ink)"
          :lang="LANG[reader.language]"
        >
          {{ reader.why }}
          <button
            type="button"
            class="cursor-pointer font-semibold underline underline-offset-3 hover:no-underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--c)"
            :aria-pressed="left[at]"
            @click="leave"
          >
            {{ reader.leave }}
          </button>
        </p>
      </div>
      <template #keys>
        <div
          class="bank [--bank-h:76px]"
          role="group"
          aria-label="Readers"
        >
          <button
            v-for="(person, index) in READERS"
            :key="person.name"
            type="button"
            class="k flex-col items-start! gap-2.5! font-sans! tracking-normal! normal-case! [--k-fs:14px] [--k-px:12px]! sm:[--k-px:20px]!"
            :aria-pressed="index === at"
            @click="at = index"
          >
            <span class="flex w-full items-baseline justify-between gap-2">{{ person.name }}<span class="text-xs font-normal text-(--ink-dim) max-sm:hidden">{{ person.language }}</span></span>
            <span class="flex items-center gap-2 text-xs font-medium sm:text-sm"><Led :tone="tone(index)" />{{ status(index) }}</span>
          </button>
        </div>
      </template>
    </HomeInstrumentShell>
  </div>
</template>
