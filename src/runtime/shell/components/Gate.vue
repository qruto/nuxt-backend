<script setup lang="ts">
import { computed, watch } from 'vue'
import { useLabels, type BackendLabels, type LabelOverrides } from '../../core/composables/use-labels'
import { useGate } from '../composables/use-gate'
import type { GateSlots, GateVerdict } from './gate'
import { SingleRoot } from '../../core/utils/vnodes'
import GateQuota from './GateQuota.vue'

/**
 * Renders its content only for the people every check it names admits:
 * signed in (`signed-in`), an app-wide role (`role`), the active workspace
 * or a role in it (`workspace`), a feature of the plan (`feature`), or
 * room left on a quota (`quota`, `amount`). Naming any check also asks for
 * a sign-in, so a signed-out visitor gets the `fallback`. Exactly one slot
 * renders: the content, `fallback` when a check fails, `loading` while
 * they load (the server render, and the browser until it has hydrated), and
 * `error` when the plan's features or quotas could not be read: never the
 * content, and never the `fallback`, which would tell a subscriber to buy
 * what they have.
 * The logic is `useGate`, so markup of your own can do the same.
 *
 * Without a `fallback`, a failed check renders nothing, except `quota`: it
 * says how many are used of how many, names the plans on sale that allow
 * enough and links to the first on the pricing page; a workspace member who
 * manages no billing is asked to ask an owner or admin instead. Its words
 * are the `quota` labels, and its states `data-quota` attributes.
 *
 * It decides what the screen shows, never what a person may do: the
 * function behind the content checks the same rule. The checks it reads
 * are the ones named when it mounts; their values follow the props, and a
 * check set only later keeps it closed.
 *
 * @example
 * ```vue
 * <Gate feature="illustrations">
 *   <NuxtLink to="/strips/new">New strip</NuxtLink>
 *   <template #fallback><UpgradePrompt feature="illustrations" /></template>
 * </Gate>
 * ```
 */
// eslint-disable-next-line vue/multi-word-component-names -- the public name the docs and apps use
defineOptions({ name: 'Gate' })

const props = withDefaults(defineProps<{
  /** Only a signed-in account that is not banned. */
  signedIn?: boolean
  /** An app-wide role, or several: any one passes. */
  role?: string | string[]
  /** `true`: the session has an active workspace. A built-in role or a list (`'owner'`, `['owner', 'admin']`): the person holds one of them there. */
  workspace?: boolean | string | string[]
  /** A feature of the active workspace's plan, by its catalog key, or several: any one passes. */
  feature?: string | string[]
  /** A quota of the plan, by its catalog key: passes while it has room for `amount` more. */
  quota?: string
  /** How many the content needs room for, with `quota`: a whole number, at least 1 (the default), so a gate never opens on 0. */
  amount?: number
  /** What the quota counts, as its sentence names it ("strips"). Defaults to the catalog's `description`, else its key, in words. */
  name?: string
  /** Copy for the quota's sentence, over `appConfig.backend.labels.quota` and the translations. */
  labels?: LabelOverrides<BackendLabels['quota']>
}>(), { signedIn: false, role: undefined, workspace: undefined, feature: undefined, quota: undefined, amount: 1, name: undefined, labels: undefined })
defineEmits({})
const slots = defineSlots<GateSlots>()

// The workspace and the plan are read only for a gate set up with those
// checks, so a role gate subscribes to no plan. A check whose prop is set
// only later has nothing to read it, and keeps the gate closed.
const named = (value: unknown) => value !== undefined && value !== false
const reads = { workspace: named(props.workspace), feature: named(props.feature), quota: named(props.quota) }
const late = computed(() => (['workspace', 'feature', 'quota'] as const).find(check => !reads[check] && named(props[check])))
if (import.meta.dev) {
  const stop = watch(late, (check) => {
    if (!check) return
    console.warn(`[nuxt-backend] <Gate>: \`${check}\` was set after the gate was mounted, so nothing reads it and the gate stays closed. Set it from the start, or key the gate on it.`)
    stop()
  })
}
const gate = useGate({
  signedIn: () => props.signedIn,
  role: () => props.role,
  workspace: reads.workspace ? () => props.workspace : undefined,
  feature: reads.feature ? () => props.feature : undefined,
  quota: reads.quota ? () => props.quota : undefined,
  amount: () => props.amount,
  name: () => props.name,
})
const { t } = useLabels('quota', () => props.labels)

// The gate's state, as the slots it has: without a `loading` or an `error`
// slot, a plan that loads or fails says so in the quota's words, or nothing.
const verdict = computed<GateVerdict>(() => {
  if (late.value) return { kind: 'fallback' }
  const state = gate.state.value
  if (state.kind === 'loading' && state.reading === 'plan' && slots.loading === undefined) return props.quota !== undefined ? { kind: 'quota-loading' } : { kind: 'nothing' }
  if (state.kind === 'error' && slots.error === undefined) return props.quota !== undefined ? { kind: 'quota-error' } : { kind: 'nothing' }
  return state.kind === 'loading' ? { kind: 'loading' } : state
})
</script>

<template>
  <SingleRoot>
    <slot
      v-if="verdict.kind === 'content'"
      v-bind="verdict.content"
    />
    <slot
      v-else-if="verdict.kind === 'loading'"
      name="loading"
    />
    <slot
      v-else-if="verdict.kind === 'fallback'"
      name="fallback"
    />
    <slot
      v-else-if="verdict.kind === 'error'"
      name="error"
      :error="verdict.error"
    />
    <p
      v-else-if="verdict.kind === 'quota-loading'"
      data-backend
      data-quota="loading"
      role="status"
      aria-busy="true"
    >
      {{ t('loading') }}
    </p>
    <p
      v-else-if="verdict.kind === 'quota-error'"
      data-backend
      data-quota="error"
      role="alert"
    >
      {{ t('unavailable') }}
    </p>
    <GateQuota
      v-else-if="verdict.kind === 'quota'"
      :quota="verdict.quota"
      :name="verdict.name"
      :limit="verdict.limit"
      :used="verdict.used"
      :amount="verdict.amount"
      :labels="labels"
    >
      <template
        v-if="slots.fallback"
        #fallback="context"
      >
        <slot
          name="fallback"
          v-bind="context"
        />
      </template>
    </GateQuota>
  </SingleRoot>
</template>
