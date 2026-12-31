import type { ApiKey } from '../../composables/use-api-keys'
import type { UseApiKeySettingsReturn } from '../../composables/use-api-key-settings'

/** What every slot of `<ApiKeySettings>` receives: the composable the component runs, `useApiKeySettings()`. */
export interface ApiKeySettingsSlotContext {
  settings: UseApiKeySettingsReturn
}

/** `<ApiKeySettings>`'s slots. */
export interface ApiKeySettingsSlots {
  /** The heading and the line under it. */
  header: (context: ApiKeySettingsSlotContext) => unknown
  /** One key's row, with the key. */
  key: (context: ApiKeySettingsSlotContext & { entry: ApiKey }) => unknown
}
