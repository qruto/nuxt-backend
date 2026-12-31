import { join, relative } from 'node:path'
import { backendFileOf } from '../backend-file'
import { type Outcome, withContract } from './contract'
import { eject, type Ejectable, ejectables, ejectedFiles, type EjectReport } from './eject'
import { type EjectedChange, ejectedChanges, formatEjected } from './ejected'
import { refusal } from './failure'

/** The ejected file's path for a message, relative to the current directory. */
const shown = (rootDir: string, file: string) => relative(process.cwd(), join(rootDir, file)) || file

/** One thing `eject --list` names. */
interface EjectTarget {
  /** What `eject` takes: `PricingPlanCard`, `page:pricing`, `email:invite`, `api`. */
  target: string
  kind: Ejectable['kind'] | 'api'
  /** Whether the app holds its own copy, or for `api` its own list. */
  ejected: boolean
}

/** Every target, with whether the app owns it already. */
async function listTargets(rootDir: string): Promise<Outcome<EjectTarget[]>> {
  const file = await backendFileOf(rootDir)
  const ejected = new Set(ejectedFiles(rootDir).map(file => file.target))
  const data: EjectTarget[] = [
    ...ejectables(rootDir).map(({ target, kind }) => ({ target, kind, ejected: ejected.has(target) })),
    { target: 'api', kind: 'api', ejected: file !== null && !file.star && file.listed.length > 0 },
  ]
  return { data, lines: data.map(entry => `${entry.ejected ? '✓' : ' '} ${entry.target.padEnd(28)} ${entry.kind}`) }
}

export const ejectCommand = withContract('eject', {
  sideEffects: ['writes project files'],
  byFlag: { '--list': ['reads only'], '--diff': ['reads only'] },
  data: '`{ target, version, written, todo? }`. `written` lists the files it wrote, each stamped with `version`. With `--list`, `data` is `[{ target, kind, ejected }]`. With `--diff`, it is `[{ target, file, from, to, changes, removed?, diff? }]`',
  exitCodes: {
    0: 'the source was copied',
    2: 'no target or an unknown one, a file in the way without `--force`, or no page file that gives the path nuxt.config sets',
  },
}, {
  meta: { name: 'eject', description: 'Copy a part\'s, a page\'s or an email\'s packaged source into the app, stamped with its version, so the app owns it; api lists the packaged functions backend.ts exports, by name' },
  args: {
    'target': { type: 'positional', description: 'A part or a component (`PricingPlanCard`), `page:<key>`, `email:<name>`, or `api`: backend.ts\'s star as the list of the functions it exports', required: false },
    'list': { type: 'boolean', description: 'Print every name it can eject, and change nothing', default: false },
    'diff': { type: 'boolean', description: 'Print what changed in the packaged source of each file the app ejected, or of the one named, since the version it was ejected from, and change nothing', default: false },
    'force': { type: 'boolean', description: 'Overwrite a file of that name already in the app', default: false },
    'dry-run': { type: 'boolean', description: 'Name the files it would write, and write none', default: false },
  },
  async run({ args, rootDir, dryRun }): Promise<Outcome<EjectReport | EjectTarget[] | EjectedChange[]>> {
    if (args.list) return listTargets(rootDir)
    if (args.diff) {
      const data = await ejectedChanges(rootDir, args.target ? { only: args.target } : {})
      return { data, lines: formatEjected(data) }
    }
    if (!args.target) throw refusal('name what to eject: a part or a component, page:<key>, email:<name> or api.', { code: 'usage', fix: 'npx nuxt-backend eject --list' })
    const data = await eject(rootDir, args.target, { force: args.force, dryRun })
    return {
      data,
      lines: [
        ...data.written.map(file => `${dryRun ? '→' : '✔'} ${shown(rootDir, file).padEnd(40)} from nuxt-backend ${data.version}`),
        ...data.todo ? [`  ↳ ${data.todo}`] : [],
      ],
    }
  },
})
