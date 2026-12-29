<script setup lang="ts">
import type { BillingApi } from '../composables/use-billing'
import { useBillingPortalLink } from '../composables/use-billing-links'
import type { BackendError } from '../../core/utils/backend-error'
import type { BillingLinkSlots } from './billing-links'

/**
 * A link that opens the billing customer portal for the caller's billing
 * entity, through the app's `createPortal`, on click. With
 * workspaces the portal is the caller's own member of the workspace's
 * billing customer: anyone but its owner or an admin is refused
 * (`forbidden`, reason `not_billing_manager`), as is a manager on Dodo or
 * Creem where the customer's address is somebody else's; an entity that
 * never paid has no portal yet (`not_ready`, reason `no_customer`) — both emitted
 * as `error`. It renders nothing for a caller the server says manages none
 * of the billing (`useBilling().canManage`).
 * The logic is `useBillingPortalLink`, so markup of your own can do the same.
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
