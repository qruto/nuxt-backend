import type { FunctionReference } from 'convex/server'
import { computed, reactive, ref, shallowRef, useId } from 'vue'
import { useAction } from 'nuxt-convex-module/client'
import type { CancellationRequest } from '../../../convex/billing/types/lifecycle'
import { useLabels } from '../../core/composables/use-labels'
import { useActiveLocale } from '../../core/utils/active-locale'
import { getBackendError } from '../../core/utils/backend-error'
import { formatDate } from '../../core/utils/format'
import { missingFunction } from '../../core/utils/missing-function'
import { useBackendNamespace } from '../../core/utils/namespace'
import { useHumanCheck } from '../../protection/composables/use-human-check'

// The `cancel` page's form, headless (`CancelContract.vue`), through the
// `requestCancellation` of `defineBackend({ billing: { lifecycle: { cancelPage } } })`.

/** The billing function the form calls. */
interface CancelPageRefs {
  requestCancellation?: FunctionReference<'action', 'public', CancellationRequest, { receivedAt: number }>
}

/** Give the person a text file to keep, from the browser alone. */
function saveText(name: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }))
  const link = Object.assign(document.createElement('a'), { href: url, download: name })
  link.click()
  URL.revokeObjectURL(url)
}

/**
 * The cancellation a person declares: its kind (and the reason of one for
 * cause), their name, the address on their account, the contract in their
 * words and when it should end. Once sent, `sent` holds when it was
 * received and what it said, and `save` hands both over as a text file: the
 * law asks for a copy the person can keep.
 *
 * @internal
 */
export function useCancelContract() {
  const api = useBackendNamespace<CancelPageRefs>('billing', 'CancelContract')
  const send = api.requestCancellation ? useAction(api.requestCancellation) : null
  const human = useHumanCheck()
  const activeLocale = useActiveLocale()
  const { t, errorMessage, locale } = useLabels('cancelPage')
  const id = useId()
  const form = reactive({ kind: 'ordinary' as CancellationRequest['kind'], reason: '', name: '', email: '', contract: '', when: 'earliest' as 'earliest' | 'date', endsOn: '' })
  const isSending = ref(false)
  const error = ref<unknown>(null)
  /** What was sent, once it was received. */
  const sent = shallowRef<{ at: number, declared: CancellationRequest } | null>(null)

  /** The form's answers, as the backend takes them. */
  const declaration = (): CancellationRequest => ({
    kind: form.kind,
    name: form.name.trim(),
    email: form.email.trim(),
    contract: form.contract.trim(),
    ...(form.kind === 'cause' ? { reason: form.reason.trim() } : {}),
    ...(form.when === 'date' ? { endsOn: form.endsOn } : {}),
  })

  async function submit(): Promise<void> {
    if (isSending.value) return
    error.value = null
    isSending.value = true
    try {
      if (!send) throw missingFunction('requestCancellation', 'The cancel page', 'billing.lifecycle.cancelPage')
      const declared = declaration()
      const token = await human.token('cancellation', declared.email)
      const language = activeLocale()
      const { receivedAt } = await send({ ...declared, ...(language ? { locale: language } : {}), human: token })
      sent.value = { at: receivedAt, declared }
    }
    catch (cause) {
      error.value = cause
    }
    finally {
      isSending.value = false
    }
  }

  const receipt = computed(() => {
    if (!sent.value) return null
    const { at, declared } = sent.value
    return {
      at: formatDate(at, { dateStyle: 'long', timeStyle: 'long' }, locale.value),
      rows: [
        { key: 'kind', label: t('kind'), value: t(`kinds.${declared.kind}`) },
        ...(declared.reason ? [{ key: 'reason', label: t('reason'), value: declared.reason }] : []),
        { key: 'name', label: t('name'), value: declared.name },
        { key: 'email', label: t('email'), value: declared.email },
        { key: 'contract', label: t('contract'), value: declared.contract },
        // A date alone is midnight in UTC: read back there, it stays the day they chose.
        { key: 'end', label: t('end'), value: declared.endsOn ? formatDate(declared.endsOn, { dateStyle: 'long', timeZone: 'UTC' }, locale.value) : t('earliest') },
      ],
    }
  })

  function save(): void {
    if (!receipt.value) return
    const { at, rows } = receipt.value
    const head = t('copy', { at, button: t('send'), site: window.location.host })
    saveText('cancellation.txt', `${[head, ...rows.map(({ label, value }) => `${label}\n${value}`)].join('\n\n')}\n`)
  }

  return {
    id,
    t,
    form,
    isSending,
    receipt,
    invalidField: computed(() => (getBackendError(error.value)?.data as { field?: string } | undefined)?.field),
    errorText: computed(() => (error.value ? errorMessage(error.value) : null)),
    submit,
    save,
  }
}
