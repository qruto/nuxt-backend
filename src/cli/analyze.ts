import { halvesOf, runAnalyze, type AnalyzeOptions } from '../analyze/run'
import { budgetFailures, BUDGET_FLAGS, formatReport } from '../analyze/report'
import { formatSize, parseSize } from '../analyze/sizes'
import type { AnalyzeReport, BundleId } from '../analyze/types'
import { type Outcome, withContract } from './contract'
import { refusal } from './failure'

const FLAG_OF_BUNDLE: Readonly<Record<BundleId, 'max-convex' | 'max-client' | 'max-server'>> = {
  convex: 'max-convex',
  client: 'max-client',
  server: 'max-server',
}

/** The flags as run options. Refused: a bad `--only`, a bad size, a budget for a half that is not measured. */
function readOptions(args: { only?: string } & Partial<Record<(typeof FLAG_OF_BUNDLE)[BundleId], string>>): AnalyzeOptions {
  const { only } = args
  if (only !== undefined && only !== 'convex' && only !== 'nuxt') throw refusal(`--only takes convex or nuxt, not "${only}".`)
  const halves = halvesOf(only)
  const limits: Partial<Record<BundleId, number>> = {}
  for (const bundle of Object.keys(FLAG_OF_BUNDLE) as BundleId[]) {
    const given = args[FLAG_OF_BUNDLE[bundle]]
    if (given === undefined) continue
    const bytes = parseSize(given)
    if (bytes === null) throw refusal(`${BUDGET_FLAGS[bundle]} takes a size such as 8MB or 350kB, not "${given}".`)
    const half = bundle === 'convex' ? 'convex' : 'nuxt'
    if (!halves.includes(half)) throw refusal(`${BUDGET_FLAGS[bundle]} needs the ${half === 'nuxt' ? 'Nuxt build' : 'Convex bundle'}: drop --only ${only}.`)
    limits[bundle] = bytes
  }
  return { ...only ? { only } : {}, limits }
}

export const analyze = withContract('analyze', {
  sideEffects: ['reads only'],
  data: '`{ version, ranAt, bundles: [{ id, title, bytes, gzipBytes, sourceMapBytes, parts, packages, shares, insights, notes }], budgets: [{ bundle, flag, limit, bytes, over, grew }], failures: [{ half, message }] }`. `id` is `convex`, `client` or `server`. `bytes` is the size of the code without source maps',
  exitCodes: {
    0: 'measured, and within every budget given',
    1: 'a bundle is over its budget, `backend/_generated/` is missing, or a build failed',
  },
}, {
  meta: { name: 'analyze', description: 'Measure the backend\'s Convex bundle and the Nuxt app\'s client and server bundles: the largest packages, the share nuxt-backend and your code bring, and the insights that would shrink them. --max-convex, --max-client and --max-server fail a bundle over its budget' },
  args: {
    'only': { type: 'string', description: 'Measure one half: convex (seconds, no Nuxt build) or nuxt' },
    'max-convex': { type: 'string', description: 'Fail when the Convex bundle\'s code, without source maps, is larger (8MB, 500kB)' },
    'max-client': { type: 'string', description: 'Fail when the Nuxt client bundle is larger' },
    'max-server': { type: 'string', description: 'Fail when the Nuxt server bundle is larger' },
  },
  async run({ args, rootDir }): Promise<Outcome<AnalyzeReport>> {
    const options = readOptions(args)
    const report = await runAnalyze(rootDir, options, { print: line => console.error(line) })
    const over = budgetFailures(report)
    const errors = [
      ...report.failures.map(({ half, message }) => ({ code: `${half}-unmeasured`, message })),
      ...over.map(line => ({ code: 'over-budget', message: `over budget: ${line}` })),
    ]
    const within = Object.entries(options.limits ?? {}).map(([bundle, bytes]) => `${bundle} ${formatSize(bytes)}`)
    return {
      data: report,
      errors,
      lines: [
        ...formatReport(report),
        ...over.map(line => `[nuxt-backend] over budget: ${line}`),
        ...errors.length === 0 && within.length ? [`[nuxt-backend] every bundle is within its budget (${within.join(', ')})`] : [],
      ],
    }
  },
})
