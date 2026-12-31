/**
 * A screen that can be pressed lights its pixels where the pointer is, and a
 * press sends a ring of them out from there (`lcd` in assets/css/console.css
 * draws both). This says where: `--x` and `--y` on the screen, and `--ring`,
 * how far the ring has come. The needle of the search goes there too (`dial`).
 * One set of listeners serves every page.
 */
export default defineNuxtPlugin(() => {
  const screenAt = ({ target }: Event) =>
    target instanceof Element ? target.closest<HTMLElement>('a.lcd, button.lcd, .dial') : null

  const point = (event: PointerEvent) => {
    const screen = screenAt(event)
    if (!screen) return null
    const { left, top } = screen.getBoundingClientRect()
    screen.style.setProperty('--x', `${event.clientX - left - screen.clientLeft}px`)
    screen.style.setProperty('--y', `${event.clientY - top - screen.clientTop}px`)
    return screen
  }

  // The light goes back to what the screen has by then: lit under a pointer, out under none.
  const ring = (screen: HTMLElement) => {
    if (prefersStill() || !screen.matches('.lcd')) return
    const reach = Math.hypot(screen.offsetWidth, screen.offsetHeight) + 80
    screen.animate(
      [{ '--ring': '0px', '--glow': 1 }, { '--glow': 1, 'offset': 0.5 }, { '--ring': `${reach}px` }],
      { duration: 700, easing: 'cubic-bezier(0.3, 0.6, 0.4, 1)', pseudoElement: '::before' },
    )
  }

  // A finger that lands may be about to scroll: the ring waits to see.
  let waiting: { screen: HTMLElement, timer: ReturnType<typeof setTimeout> } | undefined
  const settle = (press: boolean) => {
    if (!waiting) return
    clearTimeout(waiting.timer)
    if (press) ring(waiting.screen)
    waiting = undefined
  }

  const options = { passive: true, capture: true }
  document.addEventListener('pointermove', event => event.pointerType !== 'touch' && point(event), options)
  document.addEventListener('pointerdown', (event) => {
    const screen = event.button === 0 && point(event)
    if (!screen) return
    if (event.pointerType !== 'touch') return ring(screen)
    waiting = { screen, timer: setTimeout(settle, 110, true) }
  }, options)
  document.addEventListener('pointerup', () => settle(true), options)
  document.addEventListener('pointercancel', () => settle(false), options)
})
