import { defineCommand } from 'citty'
import { type AccessAdmitReport, ADMISSION_DAYS, admitCleaned, admitInputRefusal, CLI_ADMISSION_LABEL } from './admin'
import { type Outcome, withContract } from './contract'
import { refusal } from './failure'
import { targetKeyRefusal } from './target'

// `nuxt-backend access`: the launch access an app runs in phases (early
// access, invite only, public), from the terminal. `admit` gives addresses
// an invitation each, as the admin console's Access tab does, for a drill,
// an end-to-end test or a first tester, with nobody signed in to the console.

/** The addresses a run names: the first positional and every one after it, each also split on commas. */
function addressesOf(args: { email?: string, _?: string[] }): string[] {
  const words = [...new Set([args.email, ...(args._ ?? [])].filter((word): word is string => typeof word === 'string'))]
  return words.flatMap(word => word.split(',')).map(word => word.trim()).filter(Boolean)
}

/** Why an address was skipped, as a person reads it. */
const SKIPPED: Readonly<Record<AccessAdmitReport['skipped'][number]['reason'], string>> = {
  account: 'it has an account',
  reserved: 'a reserved test domain',
  malformed: 'not an address',
}

/** The report as the lines a person reads. */
function admitLines({ admitted, skipped, expiresAt }: AccessAdmitReport, { prod, dryRun }: { prod: boolean, dryRun: boolean }): string[] {
  const until = new Date(expiresAt).toISOString().slice(0, 10)
  return [
    ...admitted.length ? [`[nuxt-backend] access admit: ${admitted.join(', ')} ${dryRun ? 'would be admitted' : 'may sign up'} on the ${prod ? 'production' : 'dev'} deployment until ${until}, whatever the phase.`] : [],
    ...skipped.map(({ email, reason }) => `[nuxt-backend] access admit: skipped ${email} (${SKIPPED[reason]}).`),
  ]
}

export const accessAdmit = withContract('access admit', {
  sideEffects: ['writes the dev deployment'],
  byFlag: { '--prod --yes': ['writes production'] },
  data: '`{ admitted, skipped: [{ email, reason }], expiresAt }`: `reason` is `malformed`, `reserved` or `account`, and `expiresAt` epoch ms',
  exitCodes: {
    0: 'each address holds an invitation, or was skipped with its reason',
  },
}, {
  meta: { name: 'admit', description: 'Let addresses sign up while the app is closed: an invitation by address each, as the admin console\'s Access tab gives one, with no email sent. An address with an account is skipped' },
  args: {
    'email': { type: 'positional', description: 'The address to admit; name several, or separate them with commas', required: true },
    'prod': { type: 'boolean', description: 'Admit on the production deployment', default: false },
    'label': { type: 'string', description: `What the Access tab lists the invitations under (default "${CLI_ADMISSION_LABEL}")`, default: CLI_ADMISSION_LABEL },
    'days': { type: 'string', description: `How many days the invitations admit (default ${ADMISSION_DAYS}, at most 365)`, default: String(ADMISSION_DAYS) },
    'dry-run': { type: 'boolean', description: 'Print which addresses it would admit, and admit none; one that has an account is only found, and skipped, by the run itself', default: false },
  },
  async run({ args, rootDir, dryRun }): Promise<Outcome<AccessAdmitReport>> {
    const emails = addressesOf(args)
    const days = Number(args.days)
    const refused = admitInputRefusal(emails, args.label, days) ?? targetKeyRefusal(rootDir, args.prod)
    if (refused) throw refusal(refused)
    const data = await admitCleaned(rootDir, emails, { prod: args.prod, dryRun, label: args.label.trim(), expiresAt: Date.now() + days * 24 * 60 * 60 * 1000 })
    return { data, lines: admitLines(data, { prod: args.prod, dryRun }) }
  },
})

export const access = defineCommand({
  meta: { name: 'access', description: 'Launch access helpers' },
  subCommands: { admit: accessAdmit },
})
