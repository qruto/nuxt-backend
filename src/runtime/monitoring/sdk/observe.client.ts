// Registered only once the error-reporting SDK (@sentry/nuxt) is installed
// and a DSN is set (src/nuxt/monitoring.ts): an app without it never loads
// this file. It reaches the SDK through ./handoff.ts, once the SDK may be
// used, which a start at idle waits for. Replay and the feedback widget are
// imported on demand, from ./replay.ts and ./feedback.ts: named here, they
// would sit in every page's initial JavaScript, on in an app or not. The
// SDK's own `getReplay` lives in the same module as the recorder, so the
// running replay is read from the client instead.
import { watch } from 'vue'
import { defineNuxtPlugin, useNuxtApp } from '#imports'
import { useBackendConfig } from '../../core/composables/use-backend-config'
import { storageAllows } from '../../../convex/auth/account/consent.js'
import { browserCookie, useStorageChoice } from '../../auth/utils/storage-choice'
import { useStorageReader } from '../../auth/utils/storage-reader'
import { REPLAY } from './preset'
import { withSdk } from './handoff'

/** Session replay's integration, as the SDK returns it. */
type Replay = ReturnType<typeof import('@sentry/nuxt')['replayIntegration']>

/** What {@link applyReplay} drives: the SDK's replay, and how to load its integration. */
export interface ReplayControls {
  getReplay: () => Replay | undefined
  addIntegration: typeof import('@sentry/nuxt')['addIntegration']
  loadReplay: () => Promise<typeof import('./replay')['createReplay']>
  /** Whether the visitor allows it as an error is about to send what the replay holds: the browser's own word, which another tab may have changed. */
  mayStillSend: () => boolean
}

/** The controls over the SDK: the replay integration once added, as the SDK's `getReplay` reads it. */
export function replayControls({ addIntegration, getClient }: typeof import('@sentry/nuxt'), mayStillSend: () => boolean): ReplayControls {
  return {
    getReplay: () => getClient()?.getIntegrationByName<Replay>('Replay'),
    addIntegration,
    loadReplay: () => import('./replay').then(module => module.createReplay),
    mayStillSend,
  }
}

/** The visitor's latest answer, which a replay still loading reads once it arrives. */
let replayAllowed = false

/**
 * Turn session replay on or off as the visitor's choice says: loaded and
 * added (and buffering) once they allowed it, stopped without sending what
 * it held when they withdraw, buffering again when they allow it again.
 */
export async function applyReplay(allowed: boolean, sdk: ReplayControls): Promise<void> {
  replayAllowed = allowed
  const replay = sdk.getReplay()
  if (!allowed) {
    if (replay?.getRecordingMode()) void replay.stop({ flush: false })
    return
  }
  if (replay) {
    if (!replay.getRecordingMode()) replay.startBuffering()
    return
  }
  const createReplay = await sdk.loadReplay()
  // Withdrawn while it loaded, or added by an answer before this one.
  if (!replayAllowed || sdk.getReplay()) return
  const added = createReplay({ ...REPLAY.privacy, beforeErrorSampling: sdk.mayStillSend })
  if (added) sdk.addIntegration(added)
}

/**
 * The monitoring preset's browser features, both off by default:
 *
 * - **Session replay,** when the app lists `replay` in
 *   `appConfig.backend.consent.purposes`: `<ConsentPrompt>` asks for it, and
 *   replay runs only while the person on this browser allows it: after an error, the
 *   minute before it and the rest of that visit, with every text, input and
 *   medium masked, and every address scrubbed.
 * - **The user feedback widget,** when `appConfig.backend.monitoring.feedback`
 *   is `true`: a button that sends a report to the monitoring service, in the
 *   words of the `feedback` labels. It asks for no name, address or
 *   screenshot.
 */
export default defineNuxtPlugin({
  name: 'nuxt-backend:monitoring-preset',
  setup() {
    const config = useBackendConfig()
    if (config.consent?.purposes?.includes('replay')) {
      const choice = useStorageChoice()
      const reader = useStorageReader(choice)
      const allows = (value: string | undefined) => storageAllows(value, 'replay', reader.value)
      // Each answer once the SDK may be used (it may start at idle), in the order given.
      watch(() => allows(choice.value), allowed => withSdk(sdk => void applyReplay(allowed, replayControls(sdk, () => allows(browserCookie())))), { immediate: true })
    }
    if (config.monitoring?.feedback) {
      const nuxtApp = useNuxtApp()
      withSdk(() => void import('./feedback').then(({ addFeedbackWidget }) => nuxtApp.runWithContext(addFeedbackWidget)))
    }
  },
})
