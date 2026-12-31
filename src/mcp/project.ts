/**
 * The tools that read: what `check`, `doctor`, `upgrade --dry-run`, `billing check`
 * and `email inbox` print under `--json`, each from the code that command
 * runs. `doctor`, `capabilities` and `billing_check` are the diagnostics
 * engine's results (src/diagnostics/engine.ts), and `billing_check` reads
 * the provider through the provider interface, so they answer as `doctor`,
 * `deploy` and the DevTools tab do. None of them writes anything.
 */
import { z } from 'zod'
import { runCheck } from '../check/run'
import { CHECK_STEPS } from '../check/steps'
import { CAPABILITY_NAMES, type CapabilityName } from '../convex/core/capabilities'
import { billingCheck } from '../cli/billing/check'
import { deploymentOf, envelope } from '../cli/contract'
import { DEFAULT_INBOX_ADDRESS, inboxRefusal, readInbox } from '../cli/inbox'
import { runUpgrade, upgradeEnvelope } from '../cli/upgrade'
import { diagnose, doctorEnvelope, reportedCapabilities } from '../diagnostics/engine'
import { deploymentBackendEnvironment } from '../env-push'
import { defineTool, messageOf, ToolRefusal, type DevTool } from './tools'

/** A capability's name, as `--only` takes it. */
export const capabilityArg = z.enum(CAPABILITY_NAMES as [CapabilityName, ...CapabilityName[]])

/** Progress lines a command prints while it runs: on stderr, where they stay out of the protocol. */
export const toStderr = (line: string): void => console.error(line)

export function projectTools(): DevTool[] {
  return [
    defineTool({
      name: 'check',
      title: 'Check',
      description: 'Whether a change is done: `nuxt typecheck` over the app and the backend, the Vitest tests, and what `doctor` fails for, as `npx nuxt-backend check --json` prints it. Call it after a change, before saying that it works. `ok` is true only when nothing failed, and `data.unchecked` names what it left out without failing for it; backend types it could not check are in `errors`. It runs the project\'s tests, which do what they do, and takes as long as the type check and the tests do. The setup it reads is production\'s when the server runs with --prod.',
      runsCode: true,
      input: z.object({ only: z.array(z.enum(CHECK_STEPS)).optional().describe('Run only these steps') }),
      run: async ({ only }, { rootDir, prod }) => {
        const { results: _, ...outcome } = await runCheck(rootDir, { prod, ...(only?.length ? { only } : {}) }, toStderr)
        return envelope('check', outcome)
      },
    }),
    defineTool({
      name: 'doctor',
      title: 'Doctor',
      description: 'Every `doctor` finding with its status and its fix, and each capability\'s state, for the capabilities named or all of them: what `npx nuxt-backend doctor --json` prints, the envelope with the run as `data`. Read it before changing setup, and again after, to see what the change fixed. Production\'s when the server runs with --prod.',
      input: z.object({ only: z.array(capabilityArg).optional().describe('Check only these capabilities') }),
      run: async ({ only }, { rootDir, prod }) => doctorEnvelope(await diagnose(rootDir, { prod, ...(only?.length ? { only } : {}) }), { prod, dryRun: false }),
    }),
    defineTool({
      name: 'capabilities',
      title: 'Capabilities',
      description: 'Each capability\'s state, `live`, `test`, `missing` or `failing`, with its providers, its unset env and its most pressing finding: `data.status` and `data.capabilities` of `npx nuxt-backend doctor --json`, with the deployment read, and without the findings.',
      input: z.object({}),
      run: async (_args, { rootDir, prod }) => {
        const { report, project } = await diagnose(rootDir, { prod })
        return { deployment: report.deployment, project, status: report.status, capabilities: reportedCapabilities(report.capabilities) }
      },
    }),
    defineTool({
      name: 'upgrade_plan',
      title: 'Upgrade plan',
      description: 'What `npx nuxt-backend upgrade` would do, as `upgrade --dry-run --json` prints it: the scaffold files it would write, with their diffs, the functions the lock gains and loses, the ejected files an older version wrote, and where the package\'s data migrations stand. Writes nothing.',
      input: z.object({}),
      run: async (_args, { rootDir, prod }) => upgradeEnvelope(rootDir, await runUpgrade(rootDir, { dryRun: true, prod, print: toStderr }), prod),
    }),
    defineTool({
      name: 'billing_check',
      title: 'Billing check',
      description: 'The billing provider against backend/billing.catalog.ts and billing.generated.ts, on any of the four providers: doctor\'s billing findings, and each product, meter, discount or webhook `billing sync` would create, change or archive, and the drift it leaves. Reads the sandbox, or production with --prod, and writes nothing.',
      input: z.object({}),
      provider: true,
      run: async (_args, { rootDir, prod }) => envelope('billing check', await billingCheck(rootDir, { prod })),
    }),
    defineTool({
      name: 'inbox',
      title: 'Dev inbox',
      description: `The messages the dev deployment sent to one of the email provider's test addresses (${DEFAULT_INBOX_ADDRESS} by default, or delivered+<label>@resend.dev), newest first, with the newest sign-in code: how an agent finishes an email-code sign-in with no mailbox. As \`npx nuxt-backend email inbox --json\` reads it; refused on any deployment whose BACKEND_ENVIRONMENT is not \`development\`.`,
      input: z.object({ address: z.string().max(200).default(DEFAULT_INBOX_ADDRESS).describe('The test address the code was sent to') }),
      run: async ({ address }, { rootDir, prod }) => {
        const refusal = await inboxRefusal(rootDir, { prod, address })
        if (refusal) throw new ToolRefusal(refusal)
        const environment = await deploymentBackendEnvironment(rootDir)
        if (environment !== 'development') {
          throw new ToolRefusal(`inbox reads codes on a development deployment only, and this one's BACKEND_ENVIRONMENT is ${environment ?? 'not set'}. Run \`npx nuxt-backend env push\` on a dev deployment to set it.`)
        }
        const report = await readInbox(rootDir, address).catch((error: unknown) => {
          throw new ToolRefusal(`Could not read the inbox: ${messageOf(error)}. Is \`npx nuxt-backend dev\` running, and has the backend been pushed?`)
        })
        return envelope('email inbox', { deployment: deploymentOf(rootDir), data: report })
      },
    }),
  ]
}
