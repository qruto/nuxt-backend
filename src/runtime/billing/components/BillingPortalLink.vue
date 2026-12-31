<script setup lang="ts">
import type { BillingApi } from '../composables/use-billing'
import { useBillingPortalLink } from '../composables/use-billing-links'
import type { BackendError } from '../../core/utils/backend-error'
import type { BillingLinkSlots } from './billing-links'

/**
 * A link that opens the billing provider's customer portal for the caller's
 * billing entity. The click creates the session through the app's
 * `createPortal` and emits a refusal as `error`, such as `not_ready` (reason
 * `no_customer`) for an entity that never paid. With workspaces, anyone but
 * whoever manages the billing is refused (`forbidden`, reason `not_billing_manager`),
 * as is a manager on Dodo or Creem when the customer's address is somebody
 * else's. It renders nothing for a caller who manages no billing
 * (`useBilling().canManage`). To write your own markup, use
 * `useBillingPortalLink`.
 *
 * With workspaces, the portal is the caller's own member of the workspace's
 * billing customer.
 *
 * @example
 * ```vue
 * <BillingPortalLink return-url="/app/billing">Manage billing</BillingPortalLink>
 * ```
 */
defineOptions({ name: 'BillingPortalLink' })

const props = withDefaults(defineProps<{
  /** Where the portal's back link returns to, on the site's own origin. Defaults to the current page. */
  returnUrl?: string
  /**
   * Open in the same tab (the default). `false` opens a new tab, which a
   * browser may block: the tab opens only once the session exists.
   */
  redirect?: boolean
  /** Override the injected `api.backend`. */
  api?: BillingApi
}>(), { returnUrl: undefined, redirect: true, api: undefined })

const emit = defineEmits({ error: (_error: BackendError) => true })
defineSlots<BillingLinkSlots>()

const portal = useBillingPortalLink({
  returnUrl: () => props.returnUrl,
  redirect: () => props.redirect,
  api: props.api,
  onError: error => emit('error', error),
})
const { canManage } = portal
// The failure goes out as `error`: the click itself does not reject.
const onClick = (event: MouseEvent): Promise<void> => portal.open(event).catch(() => {})
const pending = portal.isPending
</script>

<template>
  <a
    v-if="canManage"
    data-backend
    href="#"
    data-billing="portal-link"
    :aria-busy="pending || undefined"
    :aria-disabled="pending || undefined"
    :data-pending="pending || undefined"
    :data-state="pending ? 'pending' : 'idle'"
    @click="onClick"
  ><slot :pending="pending" /></a>
</template>
