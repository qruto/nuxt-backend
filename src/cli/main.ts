import { defineCommand } from 'citty'
import { packageVersion } from '../dirs'

// Each subcommand loads when it runs: `nuxt-backend doctor` never imports
// what `deploy` or `mcp` need. The docs scripts and the tests load the whole
// tree through `loadCommandTree` (./contract).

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
    check: () => import('./check').then(module => module.check),
    doctor: () => import('./doctor').then(module => module.doctor),
    env: () => import('./env').then(module => module.env),
    billing: () => import('./billing/command').then(module => module.billing),
    access: () => import('./access').then(module => module.access),
    email: () => import('./email').then(module => module.email),
    eject: () => import('./eject-command').then(module => module.ejectCommand),
    backup: () => import('./backup/command').then(module => module.backup),
    deploy: () => import('./deploy').then(module => module.deploy),
    analyze: () => import('./analyze').then(module => module.analyze),
    open: () => import('./open').then(module => module.open),
    mcp: () => import('./mcp').then(module => module.mcp),
  },
})
