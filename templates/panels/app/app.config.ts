export default defineAppConfig({
  backend: {
    // <BackendNotices> in the shell offers more credits below this balance.
    billing: { lowCreditsThreshold: 30 },
    // A notification's words are labels: the inbox reads them here, its email and its
    // push from config.generated.ts, which the module writes from this file. App
    // config is one language's copy, and Panels speaks one. A multi-language app
    // gives its words per language in its i18n messages instead:
    // https://nuxt-backend.dev/docs/build/ui/customize/labels#one-language-or-many
    labels: {
      notifications: {
        strip_ready: { title: 'Your strip is ready', body: 'Open it to read and share it.' },
      },
      // Panels' own events (backend/strips.ts) as the activity trail words them.
      audit: {
        events: {
          app: {
            strip_started: '{actor} started a strip',
            strip_ready: 'A strip started by {subject} is ready',
          },
        },
      },
      // Panels' own refusals (backend/strips.ts), each a code and a reason,
      // read as errors.<code>_<reason>.
      errors: {
        forbidden_passkey_required: 'On the public demo, an idea of your own needs a passkey sign-in. Add a passkey on your security page, sign in with it, or start from one of the ideas above.',
        forbidden_hidden: 'An administrator hid this strip after a report. It can no longer be drawn or changed.',
        forbidden_not_yours: 'Only the person who started this strip, or an owner or administrator of the workspace, can delete it.',
        forbidden_reported: 'Someone reported this strip. It can be deleted once an administrator has looked at the report.',
        not_ready_idea_not_drawn: 'The demo has not drawn this idea yet. Start from another one.',
        invalid_input_not_stopped: 'This strip is still drawing, or done. Nothing to try again.',
        invalid_input_still_drawing: 'This strip is still being drawn. Cancel the drawing on its page first, or wait until it is done.',
      },
    },
  },
})
