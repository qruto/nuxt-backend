import { PEOPLE } from '../../../../../../templates/panels/backend/samplePeople'
import { ONE_CLICK } from './route'
import { createCodeHandler } from './sign-in'

// The dev server's sign-in code endpoint (registered by the try-kit module
// only where `pnpm try` serves the app to this machine alone): the log and
// its key come from the kit, in the dev server's env.
export default createCodeHandler({
  emails: PEOPLE.filter(({ key }) => (ONE_CLICK as readonly string[]).includes(key)).map(({ email }) => email),
  log: () => ({ url: process.env.TRY_KIT_DEPLOYMENT_URL!, adminKey: process.env.TRY_KIT_ADMIN_KEY! }),
  dev: import.meta.dev,
})
