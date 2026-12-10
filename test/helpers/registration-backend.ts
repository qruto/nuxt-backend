import { fileURLToPath } from 'node:url'

/** The registration fixture's backend.ts, the scaffold as an app has it. */
export const REGISTRATION_BACKEND = fileURLToPath(new URL('../fixtures/registration/backend/backend.ts', import.meta.url))

/**
 * The registration fixture's `backend`, loaded by path. A literal import
 * would pull the fixture's config.generated.ts, and the `Register`
 * augmentation in it, into the root type check, where the website's
 * augmentation already names the data model.
 */
export async function registrationBackend<T>(): Promise<T> {
  return (await import(/* @vite-ignore */ REGISTRATION_BACKEND) as { backend: T }).backend
}
