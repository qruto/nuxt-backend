// The user feedback widget, in a chunk of its own: ./observe.client.ts
// imports this file only when the app turns it on, so neither the widget nor
// the labels it reads reach a page that does not show it.
import { addIntegration, feedbackIntegration, getClient } from '@sentry/nuxt'
import { useLabels } from '../../core/composables/use-labels'

/**
 * Keep an open form from sending a replay: the recorder sends the minute it
 * holds, and goes on recording, when it hears the widget open, and a visitor
 * allowed that after an error alone. It hears nothing while it only holds;
 * a replay an error already started goes on as it was.
 */
function keepReplayHeld(): void {
  const client = getClient() as { emit: (hook: string, ...rest: unknown[]) => void, getIntegrationByName: (name: string) => unknown } | undefined
  if (!client) return
  const emit = client.emit.bind(client)
  client.emit = (hook, ...rest) => {
    const replay = client.getIntegrationByName('Replay') as { getRecordingMode: () => string | undefined } | undefined
    if (hook === 'openFeedbackWidget' && replay?.getRecordingMode() === 'buffer') return
    emit(hook, ...rest)
  }
}

/**
 * Add the widget, in the words of the `feedback` labels: it asks for no
 * name, address or screenshot. Call it inside the Nuxt app's context.
 */
export function addFeedbackWidget(): void {
  const { t } = useLabels('feedback')
  keepReplayHeld()
  addIntegration(feedbackIntegration({
    autoInject: true,
    colorScheme: 'system',
    showName: false,
    showEmail: false,
    enableScreenshot: false,
    triggerLabel: t('trigger'),
    triggerAriaLabel: t('trigger'),
    formTitle: t('title'),
    messageLabel: t('message'),
    messagePlaceholder: t('placeholder'),
    isRequiredLabel: t('required'),
    submitButtonLabel: t('submit'),
    cancelButtonLabel: t('cancel'),
    successMessageText: t('sent'),
  }))
}
