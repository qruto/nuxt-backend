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

const read = (name: string) => parse(readFileSync(new URL(`../../.github/workflows/${name}.yml`, import.meta.url), 'utf8')) as { jobs: Record<string, { steps: Step[] }> }
const { tag, build, publish } = read('release').jobs as Record<'tag' | 'build' | 'publish', { steps: Step[] }>
const steps = publish.steps
const VERSION = '1.2.3'
const HANDED_OVER = [`tarball/nuxt-backend-${VERSION}.tgz`, `assets/nuxt-backend-${VERSION}.cdx.json`, 'notes/release-notes.md']

describe('the build job of the release', () => {
  it('uploads the release notes before any dependency code runs', () => {
    const uploads = build.steps.filter(step => step.uses?.startsWith('actions/upload-artifact@'))
    expect(uploads.map(step => [step.with!.name, step.with!.path])).toEqual([['release-notes', 'release-notes.md'], ['release-assets', 'nuxt-backend-*.cdx.json'], ['tarball', 'nuxt-backend-*.tgz']])
    expect(build.steps.indexOf(uploads[0]!)).toBeLessThan(build.steps.findIndex(step => step.uses?.startsWith('pnpm/setup@')))
  })
})

describe.skipIf(process.platform === 'win32')('a re-stage of the release', () => {
  let repository: string
  const git = (...args: string[]) => spawnSync('git', ['-c', 'user.name=Ada', '-c', 'user.email=ada@example.com', '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', ...args], { cwd: repository, encoding: 'utf8' }).stdout.trim()
  const commit = (message: string) => {
    git('commit', '--allow-empty', '--no-verify', '-m', message)
    return git('rev-parse', 'HEAD')
  }
  beforeEach(() => {
    repository = realpathSync(mkdtempSync(join(tmpdir(), 'release-restage-')))
    git('init', '-q')
  })
  afterEach(() => rmSync(repository, { recursive: true, force: true }))

  const verify = (tagName: string, sha: string) => spawnSync('bash', ['-e', '-c', tag.steps.find(step => step.name === 'Verify the tag to stage again is this commit')!.run!], {
    cwd: repository, encoding: 'utf8', env: { PATH: process.env.PATH, RE_STAGE: tagName, GITHUB_SHA: sha },
  })

  it('runs every check a first release runs', () => {
    for (const name of ['Wait for CI on this commit', 'Verify HEAD is the release commit', 'Report the planned release']) {
      expect(tag.steps.find(step => step.name === name), name).toMatchObject({ run: expect.any(String) })
      expect(tag.steps.find(step => step.name === name)!.if, name).toBeUndefined()
    }
  })

  it('takes a tag on the commit it runs on, and refuses one main has moved past, a missing one and another name', () => {
    const released = commit('chore(release): v1.2.3')
    git('tag', 'v1.2.3')
    git('tag', 'latest')
    expect(verify('v1.2.3', released).status).toBe(0)
    expect(verify('latest', released).status).toBe(1)
    expect(verify('v9.9.9', released).stdout).toContain('does not exist')
    const moved = verify('v1.2.3', commit('fix: something after'))
    expect(moved.status).toBe(1)
    expect(moved.stdout).toContain('signed as built from the wrong commit')
  })
})

describe.skipIf(process.platform === 'win32')('the weekly issues', () => {
  it.each([
    ['upstream-report', 'Open or update the upstream issue', 'ci: upstream watch'],
    ['report', 'Open or update the drift issue', 'ci: weekly drift'],
  ])('%s takes the one this workflow opened, never a person\'s with the same title', (job, name, title) => {
    const folder = realpathSync(mkdtempSync(join(tmpdir(), 'weekly-issue-')))
    const listed = [{ number: 9, title, body: '', author: { login: 'someone' } }, { number: 4, title, body: '', author: { login: 'app/github-actions' } }]
    writeFileSync(join(folder, 'issues.json'), JSON.stringify(listed))
    // `gh issue list` answers through its own --jq; the rest is only written down.
    writeFileSync(join(folder, 'gh'), `#!/bin/bash\nif [ "$2" = list ]; then jq -r "\${@: -1}" "${folder}/issues.json"; else echo "$*" >> "${folder}/calls"; fi\n`)
    chmodSync(join(folder, 'gh'), 0o755)
    const { status } = spawnSync('bash', ['-e', '-c', read('weekly').jobs[job]!.steps.find(step => step.name === name)!.run!], {
      env: { PATH: `${folder}:${process.env.PATH}`, GITHUB_REPOSITORY: 'qruto/nuxt-backend', BODY: 'body', READY: '', RESULTS: 'osv=failure', RUN_URL: 'https://example.com' },
    })
    const calls = readFileSync(join(folder, 'calls'), 'utf8')
    rmSync(folder, { recursive: true, force: true })
    expect(status).toBe(0)
    expect(calls).toMatch(/^issue (?:edit|comment) --repo qruto\/nuxt-backend 4 /)
  })
})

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
      // `gh release view` finds no release, unless a test put one in `released`; `refused` has no attestation.
      write(join(root, 'bin', tool), `#!/bin/sh
echo "$PWD|$(ls -A | tr '\\n' ' ')|$*" >> "$CALLS/${tool}"
[ ! -e "$CALLS/refused" ] || [ "$1" != attestation ] || exit 1
[ "$2" != download ] || { mkdir -p released && cp "$CALLS/released" "released/nuxt-backend-${VERSION}.tgz"; }
[ "$2" != view ] || { [ -e "$CALLS/released" ] && echo false; }
`)
      chmodSync(join(root, 'bin', tool), 0o755)
    }
  })
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  /** Run one step as the runner does: bash, stopping at the first error, in the workspace. */
  function run(name: string) {
    const { status, stdout } = spawnSync('bash', ['-e', '-c', steps.find(step => step.name === name)!.run!], {
      cwd: workspace,
      encoding: 'utf8',
      env: { PATH: `${join(root, 'bin')}:/usr/bin:/bin`, CALLS: root, VERSION, BUNDLE: join(root, 'bundle.json'), GITHUB_REPOSITORY: 'qruto/nuxt-backend', GITHUB_WORKSPACE: workspace, GITHUB_SHA: 'abc', GITHUB_OUTPUT: join(root, 'output'), RUNNER_TEMP: join(root, 'temp') },
    })
    return { status, stdout }
  }

  /** How a tool was called: the directory, what that held, and the arguments. */
  const calls = (tool: string) => existsSync(join(root, tool))
    ? readFileSync(join(root, tool), 'utf8').trim().split('\n').map(line => line.split('|') as [string, string, string])
    : []

  it('unpacks each artifact into a directory of its own, and checks both before anything is signed', () => {
    const downloads = steps.filter(step => step.uses?.startsWith('actions/download-artifact@'))
    expect(downloads.map(step => step.with)).toEqual([{ name: 'tarball', path: 'tarball' }, { name: 'release-assets', path: 'assets' }, { name: 'release-notes', path: 'notes' }])
    expect(steps.map(step => step.name)).toEqual([
      'Harden runner',
      'Install pnpm',
      'Download the tarball',
      'Download the release assets',
      'Download the release notes',
      'Check what was downloaded',
      'Take the tarball of a Release that is already out',
      'Attest the tarball and the SBOM',
      'Verify the attestation',
      'Create the GitHub Release',
      'Stage the release on npm',
      'Rehearse the publish (dry run)',
      'Report',
    ])
    // A rehearsal checks them too.
    expect(steps[5]!.if).toBeUndefined()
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
    expect(args.at(-1)).toBe(`release create v${VERSION} --repo qruto/nuxt-backend --verify-tag --title v${VERSION} --notes-file notes/release-notes.md ${HANDED_OVER[0]} ${HANDED_OVER[0]}.sigstore.json ${HANDED_OVER[1]}`)
    expect(existsSync(join(workspace, `${HANDED_OVER[0]}.sigstore.json`))).toBe(true)
  })

  const TAKE = 'Take the tarball of a Release that is already out'
  const tarball = () => readFileSync(join(workspace, HANDED_OVER[0]!), 'utf8')

  it('stages its own build while the version has no Release', () => {
    write(join(workspace, HANDED_OVER[0]!), 'built now')
    expect(run(TAKE).status).toBe(0)
    expect(tarball()).toBe('built now')
    expect(existsSync(join(root, 'output'))).toBe(false)
  })

  it('stages the tarball of a Release that is out, proven to be this workflow\'s own for this commit', () => {
    write(join(workspace, HANDED_OVER[0]!), 'built now')
    write(join(root, 'released'), 'built then')
    expect(run(TAKE).status).toBe(0)
    expect(tarball()).toBe('built then')
    expect(readFileSync(join(root, 'output'), 'utf8')).toBe('tarball=true\n')
    expect(calls('gh').at(-1)![2]).toBe(`attestation verify released/nuxt-backend-${VERSION}.tgz --repo qruto/nuxt-backend --signer-workflow qruto/nuxt-backend/.github/workflows/release.yml --source-digest abc`)
    // The Release and its proof are made once: every step that makes them asks whether they are there.
    for (const name of ['Attest the tarball and the SBOM', 'Verify the attestation', 'Create the GitHub Release']) {
      expect(steps.find(step => step.name === name)!.if, name).toBe('env.DRY_RUN != \'true\' && steps.released.outputs.tarball != \'true\'')
    }
  })

  it('stages nothing when the released tarball has no such proof, or the Release shows up late', () => {
    write(join(workspace, HANDED_OVER[0]!), 'built now')
    write(join(root, 'released'), 'built then')
    write(join(root, 'refused'))
    expect(run(TAKE).status).not.toBe(0)
    expect(tarball()).toBe('built now')
    const late = run('Create the GitHub Release')
    expect(late.status).toBe(1)
    expect(late.stdout).toContain('is out already')
  })
})
