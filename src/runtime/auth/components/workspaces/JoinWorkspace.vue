<script setup lang="ts">
import { computed, h, ref, watch } from 'vue'
import { navigateTo } from '#imports'
import { busyAttributes } from '../../../core/a11y'
import type { BackendLabels, LabelOverrides } from '../../../core/composables/use-labels'
import type { BackendError } from '../../../core/utils/backend-error'
import { useOutcomeFocus } from '../../../core/utils/focus-return'
import { SingleRoot, VNodes } from '../../../core/utils/vnodes'
import type { InviteLinkPreview } from '../../../../convex/auth/types'
import { useJoinWorkspace } from '../../composables/use-join-workspace'
import { useReturnPath } from '../../composables/use-return-path'
import type { JoinWorkspaceSlotContext, JoinWorkspaceSlots } from './join-workspace'
import { useStateSlotProps } from './state-slot'

/**
 * What a workspace's invite link opens (`/join#<token>`). It shows which
 * workspace the link leads to, a way to sign in for someone who is signed
 * out, and one button that joins. Joining makes the workspace the active one.
 * Someone who is in it already can open it. A link that expired, has no
 * places left or never existed says so. Whoever manages the members makes the link in
 * `<WorkspaceSettings>` or with `useWorkspaceInviteLink`.
 *
 * The Nuxt module registers a ready-made page rendering this component
 * (module option `pages.join`). Markup with `data-invitation` attributes,
 * or replace any state via its slot. The logic is `useJoinWorkspace`, so
 * markup of your own can do the same.
 *
 * @example
 * ```vue
 * <JoinWorkspace @joined="workspace => track('joined', workspace.id)" />
 * ```
 */
defineOptions({ name: 'JoinWorkspace' })

const props = defineProps<{
  /** The link's token. Defaults to the fragment of the current URL, which it is taken off. */
  token?: string
  /** Copy for this component, over `appConfig.backend.labels.invitation` and the translations. */
  labels?: LabelOverrides<BackendLabels['invitation']>
}>()

const emit = defineEmits({
  joined: (_workspace: InviteLinkPreview['workspace']) => true,
  error: (_error: BackendError) => true,
})
const slots = defineSlots<JoinWorkspaceSlots>()

const view = useJoinWorkspace({ token: () => props.token, labels: () => props.labels })
const { state, workspace, signInTo } = view
const { t, rich } = view.labels
const pending = view.isPending
const home = useReturnPath()
// Every failure, of the read and of an action, is handed to the app once.
watch(view.error, (failure) => {
  if (failure) emit('error', failure)
})

async function join(): Promise<void> {
  const target = workspace.value
  if (await view.join().catch(() => false) && target) emit('joined', target)
}
async function open(): Promise<void> {
  if (await view.open().catch(() => false)) await navigateTo(home.value)
}

const context = computed<JoinWorkspaceSlotContext>(() => ({
  workspace: workspace.value,
  reason: view.reason.value,
  signInTo: signInTo.value,
  join,
  open,
  isPending: pending.value,
  error: view.errorText.value ?? '',
}))
const slotProps = useStateSlotProps(slots, state, context)

const CLOSED = { 'missing': 'join.missing', 'expired': 'join.expired', 'used-up': 'join.usedUp' } as const
/** What the state says, the workspace's name in bold, in the reader's language. */
const message = computed(() => {
  const name = { workspace: h('strong', workspace.value?.name) }
  if (state.value === 'ready') return rich(signInTo.value ? 'join.signInFirst' : 'join.ready', name)
  if (state.value === 'joined') return rich('accepted', name)
  if (state.value === 'member') return rich('join.member', name)
  if (state.value === 'closed') return t(CLOSED[view.reason.value ?? 'missing'])
  return state.value === 'loading' ? t('loading') : ''
})

// Joining takes its button away: focus moves to the sentence that says it.
const root = ref<HTMLElement | null>(null)
const note = ref<HTMLElement | null>(null)
const { remember } = useOutcomeFocus(root, note, () => state.value === 'joined')

// In the template: the message is a live region, so a screen reader hears
// where the link leads and what came of joining: a link that lets nobody in
// interrupts (`alert`), everything else waits its turn (`status`).
</script>

<template>
  <SingleRoot>
    <slot
      :name="state"
      v-bind="slotProps"
    >
      <div
        ref="root"
        data-backend
        data-invitation="join"
        :data-state="state"
        :aria-busy="state === 'loading' || pending ? 'true' : undefined"
        @click.capture="remember"
      >
        <p
          v-if="state !== 'error'"
          ref="note"
          tabindex="-1"
          data-invitation="message"
          :role="state === 'closed' ? 'alert' : 'status'"
        >
          <VNodes :nodes="message" />
        </p>
        <p
          v-if="view.errorText.value"
          data-invitation="failure"
          role="alert"
        >
          {{ view.errorText.value }}
        </p>
        <a
          v-if="state === 'ready' && signInTo"
          data-invitation="sign-in"
          :href="signInTo"
        >
          {{ t('join.signIn') }}
        </a>
        <button
          v-else-if="state === 'ready'"
          data-invitation="accept"
          type="button"
          v-bind="busyAttributes(pending)"
          @click="join"
        >
          {{ pending ? t('accepting') : t('join.accept') }}
        </button>
        <button
          v-else-if="state === 'joined' || state === 'member'"
          data-invitation="open"
          type="button"
          v-bind="busyAttributes(pending)"
          @click="open"
        >
          {{ pending ? t('join.opening') : t('join.open') }}
        </button>
      </div>
    </slot>
  </SingleRoot>
</template>

<style src="./JoinWorkspace.css"></style>
