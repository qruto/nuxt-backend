import type { UseWebhookSettingsReturn } from '../../composables/use-webhook-settings'
import type { WebhookEndpoint } from '../../composables/use-webhooks'

/** What every slot of `<WebhookSettings>` receives: the composable the component runs, `useWebhookSettings()`. */
export interface WebhookSettingsSlotContext {
  settings: UseWebhookSettingsReturn
}

/** `<WebhookSettings>`'s slots. */
export interface WebhookSettingsSlots {
  /** The heading and the line under it. */
  header: (context: WebhookSettingsSlotContext) => unknown
  /** One webhook's row, with the webhook. */
  webhook: (context: WebhookSettingsSlotContext & { entry: WebhookEndpoint }) => unknown
}
