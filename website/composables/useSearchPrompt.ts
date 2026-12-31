import { useIntervalFn } from '@vueuse/core'

/** What the search says when it says nothing else, and its name. */
export const SEARCH_NAME = 'Search the docs'

/** What a reader could ask for: the words the prompt types, and the page of each. */
export const SEARCH_TOPICS = [
  { label: 'Passkeys', icon: 'i-pixelarticons-key', to: '/docs/build/auth/sign-in' },
  { label: 'Credits', icon: 'i-pixelarticons-coins', to: '/docs/build/billing/credits' },
  { label: 'A waitlist', icon: 'i-pixelarticons-users', to: '/docs/build/growth/launch/waitlist' },
  { label: 'Webhooks', icon: 'i-pixelarticons-plug', to: '/docs/ship/security/webhooks' },
  { label: 'AI jobs', icon: 'i-pixelarticons-cpu', to: '/docs/build/ai/jobs' },
  { label: 'Gifts', icon: 'i-pixelarticons-membercard', to: '/docs/build/growth/offers/gifts' },
  { label: 'Invoices', icon: 'i-pixelarticons-receipt', to: '/docs/build/billing/subscriptions/orders' },
]

/** How many ticks a whole word stands before the next. */
const HOLD = 24

/**
 * The prompt of the search, which types what there is to ask for. `type(2)`
 * tries two words and then says again what the search is, and `type(0)` goes
 * back to that at once. The header's field and the dialog it opens each have
 * one, and speak alike.
 */
export function useSearchPrompt() {
  const typed = ref(SEARCH_NAME)
  /** How many words it has tried: the header's key hint turns with them. */
  const turn = ref(0)
  let left = 0
  let held = 0

  const { pause, resume } = useIntervalFn(() => {
    const word = left > 0 ? SEARCH_TOPICS[turn.value % SEARCH_TOPICS.length]!.label.toLowerCase().replace(/^ai/, 'AI') : SEARCH_NAME
    if (typed.value === word) {
      if (word === SEARCH_NAME) return pause()
      if (++held < HOLD) return
      held = 0
      left--
      turn.value++
      return
    }
    typed.value = word.startsWith(typed.value) ? word.slice(0, typed.value.length + 1) : typed.value.slice(0, -2)
  }, 50, { immediate: false })

  function type(words: number) {
    left = words
    if (!prefersStill()) resume()
  }

  return { typed, turn, type }
}
