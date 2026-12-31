/**
 * A block of code whose lines run past its edge is scrolled with the arrow keys
 * once it has the focus. Chrome and Firefox let the focus into any box that
 * scrolls; Safari does not, so there the block says it takes it. Only a block that
 * scrolls does: any other would be one more stop on the way down the page.
 * A line in a well of the homepage (`data-sideways`, CommandLine.vue) is one too.
 */
const BLOCKS = 'pre.lcd-page, [data-sideways]'

export default defineNuxtPlugin((nuxtApp) => {
  const mark = (block: Element | null) => {
    if (!block) return
    if (block.scrollWidth > block.clientWidth) block.setAttribute('tabindex', '0')
    else block.removeAttribute('tabindex')
  }
  // It answers as a block is first seen, and as one or its lines are shown, hidden or resized.
  const sizes = new ResizeObserver(entries => entries.forEach(({ target }) => mark(target.closest(BLOCKS))))
  nuxtApp.hook('page:finish', () => {
    sizes.disconnect()
    document.querySelectorAll(`:is(${BLOCKS}), :is(${BLOCKS}) > :first-child`).forEach(part => sizes.observe(part))
  })
})
