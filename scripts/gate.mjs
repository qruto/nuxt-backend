// `pnpm gate`: the verification gate AGENTS.md asks for before a pull request,
// as one command. The steps run in that order and stop at the first failure,
// with each one's time at the end. `pnpm test` runs every project but e2e, the
// docs contract (`test:docs`) included, so it is not run twice.
//
// What it leaves to CI is listed in AGENTS.md beside the gate: the e2e
// project, the tarball, the website build and the Windows leg.
import { spawnSync } from 'node:child_process'

const STEPS = [
  ['generate'],
  ['lint'],
  ['test'],
  ['test:types'],
  ['docs:reference:check'],
  ['panels:sync', '--check'],
  ['test:quality'],
  ['test:security'],
]

const times = []
for (const [script, ...args] of STEPS) {
  const label = ['pnpm', script, ...args].join(' ')
  console.log(`\n▶ ${label}`)
  const started = performance.now()
  const run = spawnSync('pnpm', ['run', script, ...args], { stdio: 'inherit', shell: process.platform === 'win32' })
  times.push([label, (performance.now() - started) / 1000])
  if (run.status !== 0) {
    console.error(`\n✗ ${label} failed`)
    process.exit(run.status ?? 1)
  }
}
console.log('\n✓ gate passed')
for (const [label, seconds] of times) console.log(`  ${label.padEnd(30)} ${seconds.toFixed(0).padStart(4)} s`)
