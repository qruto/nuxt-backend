import { computed, reactive, ref, useId, watch } from 'vue'
import { formatDate } from '../../../core/utils/format'
import { useAdminWaitlist, type WaitlistCaps, type WaitlistEntry, type WaitlistStatus } from '../../../access/composables/use-admin-waitlist'
import { useAdminChanges } from '../../utils/admin-changes'
import type { ConfirmFn } from '../../../core/utils/confirmation'

// The Waitlist tab's state and actions, headless: `AdminWaitlist.vue`
// renders it. The list is the oldest first, narrowed by a filter, with a
// count per status; every change runs one at a time behind a recent
// sign-in, its outcome in the tab's message.

/** The most "next N" asks for at once (the same cap the server holds). */
const WAVE_MAX = 200
/** The largest wave a plan names (the same cap the server holds). */
const PLAN_MAX = 10_000

/**
 * The Waitlist tab, as state and actions. `confirm` asks before entries are
 * declined or removed (the app's, read when asking; default: the tab's `<ConfirmDialog>`).
 *
 * @internal
 */
export function useWaitlistTab(confirm?: () => ConfirmFn | undefined) {
  const filter = reactive({ status: 'waiting' as WaitlistStatus, domain: '', source: '', question: '', answer: '' })
  // The filter applies when the form is sent, not on every key.
  const applied = ref({ ...filter })
  const waitlist = useAdminWaitlist({ filter: () => applied.value })
  const changes = useAdminChanges(confirm)
  const { t, errorMessage, locale, message, running, confirmation, confirmed, change, busy } = changes
  const id = useId()
  const selected = ref<string[]>([])
  const next = ref('50')
  const caps = ref<WaitlistCaps | null | undefined>(undefined)

  const entries = computed<WaitlistEntry[]>(() => waitlist.console.value?.entries ?? [])
  const questions = computed(() => waitlist.console.value?.questions ?? {})
  // Only rows on screen stay ticked: one a wave or another administrator
  // moved out of the list must not ride along with the next decline.
  watch(() => waitlist.console.value?.entries, (rows) => {
    if (!rows) return
    const shown = new Set(rows.map(entry => entry.id))
    if (selected.value.some(entryId => !shown.has(entryId))) selected.value = selected.value.filter(entryId => shown.has(entryId))
  })

  function applyFilter() {
    applied.value = { ...filter, ...(filter.question && filter.answer ? {} : { question: '', answer: '' }) }
    selected.value = []
  }

  function clearFilter() {
    Object.assign(filter, { status: 'waiting', domain: '', source: '', question: '', answer: '' })
    applyFilter()
  }

  const allSelected = computed(() => entries.value.length > 0 && entries.value.every(entry => selected.value.includes(entry.id)))
  const toggleAll = (on: boolean) => {
    selected.value = on ? entries.value.map(entry => entry.id) : []
  }
  const toggle = (entryId: string, on: boolean) => {
    selected.value = on ? [...new Set([...selected.value, entryId])] : selected.value.filter(other => other !== entryId)
  }

  async function approve() {
    if (!selected.value.length) return
    const ids = selected.value
    const result = await change('approve', () => waitlist.admit({ ids }), count => t('waitlist.approved', { count }))
    if (result !== undefined) selected.value = []
  }

  async function approveNext() {
    const count = Math.min(WAVE_MAX, Math.max(1, Math.trunc(Number(next.value)) || 0))
    await change('next', () => waitlist.admit({ next: count }), admitted => t('waitlist.approved', { count: admitted }))
  }

  async function decline(abuse: boolean) {
    if (running.value || !selected.value.length) return
    const ids = selected.value
    if (!(await confirmed(t(abuse ? 'waitlist.abuseConfirm' : 'waitlist.declineConfirm', { count: ids.length })))) return
    // The question and a sign-in take a while: only what is still ticked goes, never one a wave admitted meanwhile.
    const result = await change(abuse ? 'abuse' : 'decline', async () => {
      const still = ids.filter(entryId => selected.value.includes(entryId))
      return still.length ? waitlist.decline(still, { abuse }) : 0
    }, count => t('waitlist.declined', { count }))
    if (result !== undefined) selected.value = []
  }

  async function saveNote(entryId: string, text: string) {
    await change(`note:${entryId}`, () => waitlist.note(entryId, text))
  }

  async function loadCaps() {
    caps.value = await waitlist.caps().catch(() => null)
  }

  // The next wave's plan, as the form edits it: filled from the saved plan
  // whenever that changes (another administrator's included).
  const plan = reactive({ size: '', opensAt: '' })
  /** A time as the date field holds it: its UTC day. */
  const dateField = (at: number) => new Date(at).toISOString().slice(0, 10)
  const savedPlan = computed(() => {
    const wave = waitlist.console.value?.wave
    return wave === undefined ? undefined : JSON.stringify(wave)
  })
  watch(savedPlan, () => {
    const wave = waitlist.console.value?.wave
    if (wave === undefined) return
    plan.size = wave ? String(wave.size) : ''
    plan.opensAt = wave?.opensAt ? dateField(wave.opensAt) : ''
  }, { immediate: true })

  async function planWave(clear = false) {
    const size = clear ? 0 : Math.min(PLAN_MAX, Math.trunc(Number(plan.size)) || 0)
    // A date left as it was keeps the saved time; a new one opens at midnight UTC.
    const kept = waitlist.console.value?.wave?.opensAt
    const opensAt = !plan.opensAt ? null : kept && dateField(kept) === plan.opensAt ? kept : Date.parse(`${plan.opensAt}T00:00:00Z`)
    // Only Clear clears: a Save without a size saves nothing.
    if (!clear && size < 1) return
    const wave = clear ? null : { size, opensAt: Number.isFinite(opensAt) ? opensAt : null }
    const saved = await change('plan', async () => {
      await waitlist.plan(wave)
      return true
    }, () => t(wave ? 'waitlist.planned' : 'waitlist.planCleared'))
    if (saved && !wave) Object.assign(plan, { size: '', opensAt: '' })
  }

  return {
    id,
    t,
    errorMessage,
    waitlist,
    data: computed(() => waitlist.console.value ?? null),
    entries,
    questions,
    message,
    running,
    busy,
    confirmation,
    statusName: (status: WaitlistStatus) => t(`waitlist.statuses.${status}`),
    date: (at: number) => formatDate(at, { dateStyle: 'medium' }, locale.value),
    answersText: (entry: WaitlistEntry) => Object.entries(entry.answers).map(([question, answer]) => `${question}: ${answer}`).join(', '),
    filter,
    applyFilter,
    clearFilter,
    selected,
    allSelected,
    toggleAll,
    toggle,
    next,
    waveMax: WAVE_MAX,
    approve,
    approveNext,
    decline,
    saveNote,
    caps,
    loadCaps,
    plan,
    planMax: PLAN_MAX,
    planWave,
    statuses: ['waiting', 'admitted', 'declined', 'joined'] as const,
    /** The status the list shows now: the applied filter's, not the one being picked. */
    listed: computed(() => applied.value.status),
  }
}

/** The Waitlist tab's state, as its parts take it. */
export type WaitlistTab = ReturnType<typeof useWaitlistTab>
