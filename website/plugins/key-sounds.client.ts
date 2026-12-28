import { soundingPart, type KeySound } from '~~/shared/key-sounds'

/**
 * Every key on the site sounds as it goes down and as it comes back up. One
 * set of listeners on the document reads the part that was pressed
 * (shared/key-sounds.ts), so a component does nothing for it. Only a
 * reader's own press sounds: a demo that plays by itself is silent.
 */
export default defineNuxtPlugin(() => {
  const { on, load, play } = useKeySounds()
  let held: KeySound | undefined
  let notch: number | undefined

  const listen = <T extends keyof DocumentEventMap>(type: T, listener: (event: DocumentEventMap[T]) => void) =>
    document.addEventListener(type, event => on.value && listener(event), { capture: true, passive: true })

  const reach = ({ target }: Event) => {
    if (soundingPart(target)) load()
  }
  listen('pointerover', reach)
  listen('focusin', reach)

  const release = () => {
    if (held) play(held, 'up')
    held = undefined
  }

  listen('pointerdown', ({ target, button, pointerType }) => {
    held = button === 0 ? soundingPart(target)?.sound : undefined
    // A finger may be about to scroll: its key sounds when it lifts (below).
    if (held && pointerType !== 'touch') play(held, 'down')
  })
  listen('pointerup', ({ pointerType }) => {
    if (pointerType !== 'touch' || !held) return release()
    play(held, 'down')
    play(held, 'up', { after: 0.06 })
    held = undefined
  })
  listen('pointercancel', () => {
    held = undefined
  })

  listen('keydown', ({ target, key, repeat }) => {
    // Space does not follow a link, and Enter does not tick a box.
    if (repeat || !(target instanceof Element) || !(key === 'Enter' ? !target.matches('input') : key === ' ' && !target.matches('a'))) return
    held = soundingPart(target)?.sound
    if (held) play(held, 'down')
  })
  listen('keyup', release)

  // A fader ticks at every twentieth of its way.
  listen('input', ({ target }) => {
    if (!(target instanceof HTMLInputElement) || target.type !== 'range') return
    const at = Math.round((target.valueAsNumber - Number(target.min)) / (Number(target.max) - Number(target.min)) * 20)
    if (at !== notch) play('small', 'down', { volume: 0.4 })
    notch = at
  })
})
