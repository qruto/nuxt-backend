import { nextTick, watch, type Ref } from 'vue'
import { focusDropped, returnFocus } from '../../core/utils/focus-return'

/** What {@link useSettingsFocus} follows, by what it finds in the markup. */
export interface SettingsFocusOptions {
  /** The section's `data-*` family: its hooks `form`, `secret-value` and `message`. */
  family: string
  root: Ref<HTMLElement | null>
  /** The form that is open: `<kind>:<id>`, as `data-opens` on the button that opens it; `null` for none. */
  form: () => string | null
  /** Whether a new secret shows. */
  secret: () => boolean
  /** The message on the page, or `null`. */
  message: () => unknown
}

/**
 * Focus follows what the person asked for: into the form as it opens and
 * onto the secret as it shows, then back to the button that opened the form.
 * When that went too, or a row took its pressed button away, onto the outcome
 * or the section, never the page.
 *
 * @internal
 */
export function useSettingsFocus({ family, root, form, secret, message }: SettingsFocusOptions): void {
  const find = (selector: string) => root.value?.querySelector<HTMLElement>(selector)
  const part = (name: string) => find(`[data-${family}="${name}"]`)
  let opener: string | null = null
  watch([form, secret], async ([open, shows]) => {
    await nextTick()
    if (open) {
      opener = open
      find(`[data-${family}="form"] :is(input, select)`)?.focus()
    }
    else if (shows) part('secret-value')?.focus()
    else if (focusDropped()) returnFocus(find(`[data-opens="${opener}"]`) ?? part('message') ?? root.value)
  })
  watch(message, async (said) => {
    await nextTick()
    if (said && focusDropped()) returnFocus(part('message'))
  })
}
