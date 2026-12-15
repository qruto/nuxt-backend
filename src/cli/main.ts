import { defineCommand } from 'citty'
import { packageVersion } from '../dirs'

// Each subcommand loads when it runs: `nuxt-backend doctor` never imports
// what `deploy` or `mcp` need. The docs scripts and the tests load the whole
// tree through `loadCommandTree` (./contract).

/** The commands a release took away, each with the one line that says what runs instead. */
const REMOVED_COMMANDS: Record<string, string> = {
  status: 'nuxt-backend status is gone since 0.7.0: run npx nuxt-backend doctor, which prints each capability\'s state above its findings (doctor --json has them as data.capabilities).',
  inbox: 'nuxt-backend inbox moved in 0.7.0: run npx nuxt-backend email inbox, with the same address and flags.',
}

/** The pointer for a command a release took away, when `rawArgs` runs one; citty would only say it is unknown. */
export function removedCommand(rawArgs: readonly string[]): string | undefined {
  const name = rawArgs.find(arg => !arg.startsWith('-'))
  return name && Object.hasOwn(REMOVED_COMMANDS, name) ? REMOVED_COMMANDS[name] : undefined
}

export const main = defineCommand({
  meta: {
    name: 'nuxt-backend',
    version: packageVersion(),
    description: 'The complete backend for a Nuxt app on Convex — scaffold and check your project',
  },
  subCommands: {
    init: () => import('./init').then(module => module.init),
    add: () => import('./add').then(module => module.add),
    dev: () => import('./dev').then(module => module.dev),
    doctor: () => import('./doctor').then(module => module.doctor),
    env: () => import('./env').then(module => module.env),
    billing: () => import('./billing/command').then(module => module.billing),
    access: () => import('./access').then(module => module.access),
    email: () => import('./email').then(module => module.email),
    upgrade: () => import('./upgrade').then(module => module.upgrade),
    eject: () => import('./eject').then(module => module.ejectCommand),
    deploy: () => import('./deploy').then(module => module.deploy),
    analyze: () => import('./analyze').then(module => module.analyze),
    open: () => import('./open').then(module => module.open),
    mcp: () => import('./mcp').then(module => module.mcp),
  },
})
