import { onMounted, ref } from 'vue'

/**
 * For a control the reader may press before the page is alive: a menu in the
 * header, the search. Bind the result to its `data-early`. A press that came
 * too early (shared/early-press.ts) is answered on mount, once, and from then
 * on the control's own listener has it.
 */
export function useEarlyPress(name: string, answer: () => void) {
  const waiting = ref<string | undefined>(name)
  onMounted(() => {
    waiting.value = undefined
    const { dataset } = document.documentElement
    if (dataset.earlyPress !== name) return
    delete dataset.earlyPress
    answer()
  })
  return waiting
}
