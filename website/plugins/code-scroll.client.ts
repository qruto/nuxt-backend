/**
 * A block of code whose lines run past its edge is scrolled with the arrow keys
 * once it has the focus. Chrome and Firefox let the focus into any box that
 * scrolls; Safari does not, so there the block says it takes it. Only a block that
 * scrolls does: any other would be one more stop on the way down the page.
 */
export default defineNuxtPlugin((nuxtApp) => {
  const mark = (block: Element) => {
    if (block.scrollWidth > block.clientWidth) block.setAttribute('tabindex', '0')
    else block.removeAttribute('tabindex')
  }
  // It answers as a block is first seen, and as one is shown, hidden or resized.
  const sizes = new ResizeObserver(entries => entries.forEach(({ target }) => mark(target)))
  nuxtApp.hook('page:finish', () => {
    sizes.disconnect()
    document.querySelectorAll('pre.lcd-page').forEach(block => sizes.observe(block))
  })
})
