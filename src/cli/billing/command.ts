import { defineCommand } from 'citty'
import { billingReset, billingResync, billingSync } from '../billing'
import { billingCheckCommand } from './check'

// The `billing` command and its subcommands. It sits apart from
// ../billing.ts, which `billing check` reads `billing sync` from, so
// neither imports the other.

export const billing = defineCommand({
  meta: { name: 'billing', description: 'Billing catalog helpers' },
  subCommands: { sync: billingSync, check: billingCheckCommand, reset: billingReset, resync: billingResync },
})
