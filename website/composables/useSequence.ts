import { useIntersectionObserver } from '@vueuse/core'
import { getCurrentScope, onScopeDispose, type Ref } from 'vue'

/** Whether the reader asked for less motion, or a review did (`?qa=reduced`). */
export const prefersStill = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches || document.documentElement.classList.contains('qa-reduced')

/** One step of a sequence: when it happens, in milliseconds from the start, and what it does. */
export type SequenceStep = readonly [at: number, step: () => void]

/**
 * A short run of timed steps, for what a homepage instrument does when its
 * key is pressed. A new run ends the last one; under reduced motion every
 * step happens at once, so the reader sees the outcome and no movement.
 */
export function useSequence() {
  let timers: Array<ReturnType<typeof setTimeout>> = []
  function stop() {
    timers.forEach(clearTimeout)
    timers = []
  }
  function run(steps: readonly SequenceStep[]) {
    stop()
    if (prefersStill()) steps.forEach(([, step]) => step())
    else timers = steps.map(([at, step]) => setTimeout(step, at))
  }
  if (getCurrentScope()) onScopeDispose(stop)
  return { run, stop }
}

/**
 * Play an instrument once, as it scrolls in. The page is served with every
 * screen in its finished state, and one in view as the page loads keeps it;
 * `blank` clears a screen that is still out of sight. Reduced motion never
 * blanks and never plays.
 */
export function usePlayOnce(target: Readonly<Ref<HTMLElement | null>>, { blank, play }: { blank: () => void, play: () => void }) {
  let first = true
  const { stop } = useIntersectionObserver(target, ([entry]) => {
    const visible = entry?.isIntersecting ?? false
    if (first) {
      first = false
      if (visible || prefersStill()) stop()
      else blank()
      return
    }
    if (!visible) return
    stop()
    play()
  }, { threshold: 0.4 })
}
