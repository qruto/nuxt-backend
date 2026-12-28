import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { parse } from 'yaml'

// The release's `publish` job holds the credentials npm and Sigstore trust,
// and works on files the `build` job made next to dependency code. Its own
// shell steps run here, on what a build hands over, with a pnpm and a gh
// that only write down where and how they were called.

interface Step { name: string, if?: string, uses?: string, with?: Record<string, unknown>, run?: string }

const workflow = parse(readFileSync(new URL('../../.github/workflows/release.yml', import.meta.url), 'utf8')) as { jobs: { publish: { steps: Step[] } } }
const steps = workflow.jobs.publish.steps
const VERSION = '1.2.3'
const HANDED_OVER = [`tarball/nuxt-backend-${VERSION}.tgz`, `assets/nuxt-backend-${VERSION}.cdx.json`, 'assets/release-notes.md']

describe.skipIf(process.platform === 'win32')('the publish job of the release', () => {
  let root: string
  let workspace: string

  const write = (path: string, text = '') => {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, text)
  }

  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'release-workflow-')))
    workspace = join(root, 'workspace')
    mkdirSync(join(root, 'temp'))
    for (const file of HANDED_OVER) write(join(workspace, file))
    write(join(root, 'bundle.json'))
    for (const tool of ['pnpm', 'gh']) {
      // `gh release view` finds no release yet.
      write(join(root, 'bin', tool), `#!/bin/sh\necho "$PWD|$(ls -A | tr '\\n' ' ')|$*" >> "$CALLS/${tool}"\n[ "$2" != view ]\n`)
      chmodSync(join(root, 'bin', tool), 0o755)
    }
  })
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  /** Run one step as the runner does: bash, stopping at the first error, in the workspace. */
  function run(name: string) {
    const { status, stdout } = spawnSync('bash', ['-e', '-c', steps.find(step => step.name === name)!.run!], {
      cwd: workspace,
      encoding: 'utf8',
      env: { PATH: `${join(root, 'bin')}:/usr/bin:/bin`, CALLS: root, VERSION, BUNDLE: join(root, 'bundle.json'), GITHUB_REPOSITORY: 'qruto/nuxt-backend', GITHUB_WORKSPACE: workspace, RUNNER_TEMP: join(root, 'temp') },
    })
    return { status, stdout }
  }

  /** How a tool was called: the directory, what that held, and the arguments. */
  const calls = (tool: string) => existsSync(join(root, tool))
    ? readFileSync(join(root, tool), 'utf8').trim().split('\n').map(line => line.split('|') as [string, string, string])
    : []

  it('unpacks each artifact into a directory of its own, and checks both before anything is signed', () => {
    const downloads = steps.filter(step => step.uses?.startsWith('actions/download-artifact@'))
    expect(downloads.map(step => step.with)).toEqual([{ name: 'tarball', path: 'tarball' }, { name: 'release-assets', path: 'assets' }])
    expect(steps.map(step => step.name)).toEqual([
      'Harden runner',
      'Install pnpm',
      'Download the tarball',
      'Download the release assets',
      'Check what was downloaded',
      'Attest the tarball and the SBOM',
      'Verify the attestation',
      'Create the GitHub Release',
      'Stage the release on npm',
      'Rehearse the publish (dry run)',
      'Report',
    ])
    // A rehearsal checks them too.
    expect(steps[4]!.if).toBeUndefined()
  })

  it.each([
    ['Stage the release on npm', '--provenance'],
    ['Rehearse the publish (dry run)', '--provenance --dry-run'],
  ])('runs pnpm in an empty directory outside the workspace, on the tarball: %s', (step, flags) => {
    expect(run(step).status).toBe(0)
    const [[cwd, held, args]] = calls('pnpm') as [[string, string, string]]
    expect(held).toBe('')
    expect(relative(workspace, cwd).startsWith('..')).toBe(true)
    expect(args).toBe(`stage publish ${join(workspace, HANDED_OVER[0]!)} ${flags}`)
  })

  it('takes the three files of the version, and stops at any other', () => {
    expect(run('Check what was downloaded').status).toBe(0)
    for (const extra of ['tarball/.pnpmfile.mjs', 'assets/.npmrc', 'tarball/nuxt-backend-9.9.9.tgz', 'assets/deep/pnpm-workspace.yaml']) {
      write(join(workspace, extra))
      const { status, stdout } = run('Check what was downloaded')
      expect(status, extra).toBe(1)
      expect(stdout).toContain(extra)
      rmSync(join(workspace, extra))
    }
    expect(run('Check what was downloaded').status).toBe(0)
    rmSync(join(workspace, HANDED_OVER[0]!))
    expect(run('Check what was downloaded').status).toBe(1)
    symlinkSync(join(root, 'bundle.json'), join(workspace, HANDED_OVER[0]!))
    expect(run('Check what was downloaded').status).toBe(1)
  })

  it('verifies the tarball and the SBOM, and releases them with the notes and the proof', () => {
    expect(run('Verify the attestation').status).toBe(0)
    expect(run('Create the GitHub Release').status).toBe(0)
    const args = calls('gh').map(([, , call]) => call)
    expect(args.slice(0, 2)).toEqual(HANDED_OVER.slice(0, 2).map(file => `attestation verify ${file} --repo qruto/nuxt-backend`))
    expect(args.at(-1)).toBe(`release create v${VERSION} --repo qruto/nuxt-backend --verify-tag --title v${VERSION} --notes-file assets/release-notes.md ${HANDED_OVER[0]} ${HANDED_OVER[0]}.sigstore.json ${HANDED_OVER[1]}`)
    expect(existsSync(join(workspace, `${HANDED_OVER[0]}.sigstore.json`))).toBe(true)
  })
})
