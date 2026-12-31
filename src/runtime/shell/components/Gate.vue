<script setup lang="ts">
import { camelize, computed, getCurrentInstance } from 'vue'
import { useLabels, type BackendLabels, type LabelOverrides } from '../../core/composables/use-labels'
import { useGate } from '../composables/use-gate'
import type { GateSlots, GateVerdict } from './gate'
import { SingleRoot } from '../../core/utils/vnodes'
import GateQuota from './GateQuota.vue'

/**
 * Renders its content only for the people every check on it admits. It
 * checks for a sign-in (`signed-in`), an app-wide role (`role`), a workspace
 * (`workspace`), what the person may do in it (`permission`), a plan's
 * feature (`feature`) or room on a quota (`quota`, `amount`). Any check also asks for a sign-in, so a
 * signed-out visitor gets the `fallback`. Exactly one slot renders: the
 * content, `fallback` when a check fails, `loading` until the checks have
 * loaded in the browser, or `error` when one couldn't be read. To write your
 * own markup, use `useGate`.
 *
 * The server render, and the browser until it has hydrated, show `loading`.
 * When the workspace, the plan's features or its quotas can't be read, the
 * `fallback` stays hidden too: it would tell a subscriber to buy what they
 * already have.
 *
 * Without a `fallback`, a failed check renders nothing, except `quota`. It
 * says how many are used of how many, names the plans on sale that allow
 * enough, and links to the first on the pricing page. A workspace member who
 * manages no billing is told to ask an owner or admin instead. Its words are
 * the `quota` labels, and its states `data-quota` attributes.
 *
 * It decides what the screen shows, never what a person may do: the function
 * behind the content checks the same rule. A check bound to a value not
 * known yet (`:feature="tool?.feature"` while `tool` loads) keeps it loading
 * until the value arrives, and `null` names no check.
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
  /** The session has an active workspace, which the content receives. */
  workspace?: boolean
  /** What the person's role in the active workspace lets them do (`strips:write`, `billing:manage`), or several: any one passes. */
  permission?: string | string[]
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
}>(), { signedIn: false, role: undefined, workspace: false, permission: undefined, feature: undefined, quota: undefined, amount: 1, name: undefined, labels: undefined })
defineEmits({})
const slots = defineSlots<GateSlots>()

// A check is named by binding its prop, even to a value not known yet: the
// gate loads until it arrives. One the parent never binds names no check,
// so a role gate never reads the plan.
const bound = new Set(Object.keys(getCurrentInstance()?.vnode.props ?? {}).map(camelize))
const check = <K extends 'signedIn' | 'role' | 'workspace' | 'permission' | 'feature' | 'quota'>(key: K) => (bound.has(key) ? () => props[key] : undefined)
const gate = useGate({
  signedIn: check('signedIn'),
  role: check('role'),
  workspace: check('workspace'),
  permission: check('permission'),
  feature: check('feature'),
  quota: check('quota'),
  amount: () => props.amount,
  name: () => props.name,
})
const { t } = useLabels('quota', () => props.labels)

// The gate's state, as the slots it has: without a `loading` or an `error`
// slot, a plan that loads or fails says so in the quota's words, or nothing.
const verdict = computed<GateVerdict>(() => {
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

<style src="./Gate.css"></style>
