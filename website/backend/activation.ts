import { defineActivation } from 'nuxt-backend/events'
import { config } from './config.generated'

// The first tasks of a new account, which <ActivationChecklist> shows above
// the strips (app/pages/strips/index.vue). Each is done once its event is
// recorded for the person: Panels records `app.strip_started` and
// `app.strip_ready` (strips.ts), the package `auth.passkey_added`. A task
// links to where it is done, unless that is the page it shows on. The last
// one is the moment Panels is worth it, so the admin console's funnel
// counts it as activated too (the `events` key of backend.ts).
export const activation = defineActivation([
  { key: 'start', label: 'Start your first strip', done: 'app.strip_started' },
  { key: 'passkey', label: 'Add a passkey, to sign in without a code', done: 'auth.passkey_added', to: config.paths.security },
  { key: 'draw', label: 'Have a strip drawn', done: 'app.strip_ready' },
])
