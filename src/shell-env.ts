// The env this process was started with, kept apart from the app's `.env`.
// Loading nuxt.config copies `.env` into `process.env`, as Nuxt does, since a
// config may read it. `.env` holds the development app's values: left there,
// they would pass for production's under `--prod`, and win over `.env.local`
// in the Convex CLI this process runs next.

/** `process.env` as it was before the first config load now under way; null while none is. */
let before: NodeJS.ProcessEnv | null = null
let loading = 0

/** The env the shell gave this process: never a value of `.env`, a config load under way or not. */
export function shellEnv(): NodeJS.ProcessEnv {
  return before ?? process.env
}

/** Run a config load, and put `process.env` back as it was once the last one under way has ended. */
export async function withConfigEnv<T>(load: () => Promise<T>): Promise<T> {
  const env = before ??= { ...process.env }
  loading++
  try {
    return await load()
  }
  finally {
    if (--loading === 0) {
      before = null
      for (const name of Object.keys(process.env)) if (!(name in env)) Reflect.deleteProperty(process.env, name)
      Object.assign(process.env, env)
    }
  }
}
