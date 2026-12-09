import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { listInstalls, listNodePrograms, removeInstall } from '../../src/main/launchers/installs'
import { LocalRuntime } from '../../src/main/launchers/runtime'
import { POSIX, type TempFolders, alive, devtoolLauncher, tempFolders, waitUntil, writeFakeDevtoolScript, writeNode, writeNpm, writeProgram } from './helpers'

/** A line logged by the fake programs. */
interface FakeRun {
  npm?: string
  npmLabel?: string
  npmNode?: string
  devtool?: string[]
  script?: string
  pid?: number
  node?: string | null
  vars?: Record<string, string | null>
}

let folders: TempFolders
let data: string
let fakeLog: string
let dist: string
let runtime: LocalRuntime
let env: NodeJS.ProcessEnv
const groups: number[] = []

/**
 * Publishes a release of Node.js in the fake nodejs.org: an archive of this system holding a node program and npm, and
 * its checksum, wrong when asked.
 * @param release The release.
 * @param wrongChecksum Whether the checksum does not match the archive.
 */
function publishNode (release: string, wrongChecksum = false): void {
  const name = `node-${release}-${process.platform === 'darwin' ? 'darwin' : 'linux'}-${process.arch === 'arm64' ? 'arm64' : 'x64'}`
  const build = path.join(folders.root, 'build', name)
  writeNode(path.join(build, 'bin', 'node'), release)
  writeNpm(path.join(build, 'bin', 'npm'))
  const folder = path.join(dist, release)
  mkdirSync(folder, { recursive: true })
  const archive = path.join(folder, `${name}.tar.gz`)
  execFileSync('tar', ['-czf', archive, '-C', path.dirname(build), name])
  const sum = createHash('sha256').update(wrongChecksum ? 'other' : readFileSync(archive)).digest('hex')
  writeFileSync(path.join(folder, 'SHASUMS256.txt'), `${'0'.repeat(64)}  ${name}.tar.xz\n${sum}  ${name}.tar.gz\n`)
}

/**
 * Reads the lines logged by the fake programs.
 * @returns The lines.
 */
function runs (): FakeRun[] {
  return existsSync(fakeLog) ? readFileSync(fakeLog, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as FakeRun) : []
}

/**
 * Reads the log of a launcher.
 * @param slug The launcher.
 * @returns Its log.
 */
function log (slug = 'demo'): string {
  const file = path.join(folders.state, `${slug}.log`)
  return existsSync(file) ? readFileSync(file, 'utf8') : ''
}

/**
 * Lists a folder of installed versions, hidden folders included.
 * @param kind The folder: `devtools` or `node`.
 * @returns The names.
 */
function installed (kind: 'devtools' | 'node'): string[] {
  const folder = path.join(data, kind)
  return existsSync(folder) ? readdirSync(folder).sort() : []
}

/**
 * Notes the process group of a started launcher, so that it is killed after the test.
 * @param slug The launcher.
 * @returns The group.
 */
function trackGroup (slug = 'demo'): number {
  const group = Number(readFileSync(path.join(folders.state, `${slug}.pid`), 'utf8').split('\n')[0])
  groups.push(group)
  return group
}

beforeEach(() => {
  folders = tempFolders()
  data = path.join(folders.root, 'data')
  dist = path.join(folders.root, 'dist')
  fakeLog = path.join(folders.root, 'fake.log')
  const devtoolJs = writeFakeDevtoolScript(path.join(folders.root, 'devtool.js'))
  writeNode(path.join(folders.bin, 'node'), 'login')
  writeNpm(path.join(folders.bin, 'npm'))
  writeProgram(path.join(folders.bin, 'curl'), `#!/bin/sh
o= u=
while [ $# -gt 0 ]; do case $1 in -o) o=$2; shift ;; -*) ;; *) u=$1 ;; esac; shift; done
f="$FAKE_DIST/\${u#https://nodejs.org/dist/}"
[ -f "$f" ] || exit 22
cat "$f" >"$o"
`)
  env = { PATH: `${folders.bin}:/usr/bin:/bin`, HOME: folders.home, SHELL: '/bin/sh', LANG: 'C', FAKE_LOG: fakeLog, FAKE_DEVTOOL_JS: devtoolJs, FAKE_DIST: dist }
  runtime = new LocalRuntime(folders.state, env, folders.home, { graceMs: 1500, pollMs: 100 }, data)
})

afterEach(() => {
  for (const group of groups.splice(0)) {
    if (alive(-group)) {
      process.kill(-group, 'SIGKILL')
    }
  }
  folders.dispose()
})

describe.runIf(POSIX)('devtool launchers', () => {
  it('installs the version once with the node of the login shell, then runs its server on the configuration folder', async () => {
    await runtime.start(devtoolLauncher({ ports: { server: 6740, dns: 5300 } }))
    const group = trackGroup()
    await waitUntil(() => runs().some(run => run.devtool))
    const [npm, devtool] = runs()
    expect(npm?.npm).toMatch(new RegExp(`^install --prefix ${data}/devtools/\\.1\\.3\\.1\\.install\\.\\w+/p --no-audit --no-fund --no-update-notifier @appsys-sas/devtool@1\\.3\\.1$`))
    expect(npm?.npmNode).toBe('login')
    expect(devtool).toEqual({ devtool: ['--config-folder', `${folders.home}/devtool-config`, 'server', '--server-port', '6740', '--dns-port', '5300'], script: `${data}/devtools/1.3.1/node_modules/.bin/devtool`, pid: group, node: 'login', vars: { v: null, nb: null, b: null } })
    expect(log()).toContain(`Installing @appsys-sas/devtool@1.3.1 in ${data}/devtools/1.3.1`)
    expect(installed('devtools')).toEqual(['1.3.1'])

    expect(await runtime.stop('demo')).toBe('stopped')
    await runtime.start(devtoolLauncher())
    trackGroup()
    await waitUntil(() => runs().filter(run => run.devtool).length === 2)
    expect(runs().filter(run => run.npm)).toHaveLength(1)
  })

  it('leaves nothing installed when npm fails', async () => {
    runtime = new LocalRuntime(folders.state, { ...env, FAKE_NPM_FAIL: '1' }, folders.home, { graceMs: 1500, pollMs: 100 }, data)
    await runtime.start(devtoolLauncher())
    await waitUntil(() => log().includes('The install of the devtool 1.3.1 failed: see the output of npm above.'))
    expect(log()).toContain('npm error fake failure')
    await waitUntil(() => installed('devtools').length === 0)
    expect((await runtime.status(['demo']))?.get('demo')?.running).toBe(false)
  })

  it('removes the folder of an install stopped midway', async () => {
    runtime = new LocalRuntime(folders.state, { ...env, FAKE_NPM_SLOW: '30' }, folders.home, { graceMs: 1500, pollMs: 100 }, data)
    await runtime.start(devtoolLauncher())
    const group = trackGroup()
    await waitUntil(() => runs().some(run => run.npm))
    expect(installed('devtools')).toHaveLength(1)
    expect(await runtime.stop('demo')).toBe('stopped')
    await waitUntil(() => !alive(-group))
    expect(installed('devtools')).toEqual([])
  })

  it('keeps one install of a version that two launchers install at once', async () => {
    runtime = new LocalRuntime(folders.state, { ...env, FAKE_NPM_SLOW: '1' }, folders.home, { graceMs: 1500, pollMs: 100 }, data)
    await Promise.all([runtime.start(devtoolLauncher({ slug: 'a' })), runtime.start(devtoolLauncher({ slug: 'b' }))])
    trackGroup('a')
    trackGroup('b')
    await waitUntil(() => runs().filter(run => run.devtool).length === 2)
    expect(runs().filter(run => run.npm)).toHaveLength(2)
    expect(installed('devtools')).toEqual(['1.3.1'])
    expect(runs().filter(run => run.devtool).map(run => run.script)).toEqual([`${data}/devtools/1.3.1/node_modules/.bin/devtool`, `${data}/devtools/1.3.1/node_modules/.bin/devtool`])
  })

  it('tells why it cannot run without a node program of version 24 or later', async () => {
    const old = writeNode(path.join(folders.root, 'old', 'node'), 'old', 'v22.1.0')
    await runtime.start(devtoolLauncher({ slug: 'old', node: old }))
    await waitUntil(() => log('old').includes(`Node.js 24 or later is needed to run the devtool, and ${old} is Node.js v22.1.0: choose another Node.js in the settings.`))

    await runtime.start(devtoolLauncher({ slug: 'missing', node: path.join(folders.root, 'missing', 'node') }))
    await waitUntil(() => log('missing').includes(`The node program ${folders.root}/missing/node cannot be run: choose another Node.js in the settings.`))

    writeFileSync(path.join(folders.home, '.profile'), 'PATH=/nonexistent\nexport PATH\n')
    await runtime.start(devtoolLauncher({ slug: 'login' }))
    await waitUntil(() => log('login').includes('Node.js 24 or later is needed to run the devtool, and node was not found by your login shell: choose a Node.js in the settings.'))
    expect(runs()).toEqual([])
  })

  it('runs a node program given by its path, home-relative, and the npm next to it', async () => {
    writeNode(path.join(folders.home, '.nvm', 'versions', 'node', 'v24.1.0', 'bin', 'node'), 'nvm')
    writeNpm(path.join(folders.home, '.nvm', 'versions', 'node', 'v24.1.0', 'bin', 'npm'), 'nvm-npm')
    await runtime.start(devtoolLauncher({ node: '~/.nvm/versions/node/v24.1.0/bin/node' }))
    trackGroup()
    await waitUntil(() => runs().some(run => run.devtool))
    expect(runs().find(run => run.npm)).toMatchObject({ npmLabel: 'nvm-npm', npmNode: 'nvm' })
    expect(runs().find(run => run.devtool)?.node).toBe('nvm')
  })

  it('runs npm with the node program chosen, whatever its name', async () => {
    const custom = writeNode(path.join(folders.root, 'custom', 'node24'), 'custom')
    await runtime.start(devtoolLauncher({ node: custom }))
    trackGroup()
    await waitUntil(() => runs().some(run => run.devtool))
    expect(runs().find(run => run.npm)).toMatchObject({ npmLabel: 'npm', npmNode: 'custom' })
    expect(runs().find(run => run.devtool)?.node).toBe('custom')
  })

  it('gives its environment to the devtool server only, whatever the names of its variables', async () => {
    await runtime.start(devtoolLauncher({ env: { v: 'production', nb: 'it\'s "$x"', b: '' } }))
    trackGroup()
    await waitUntil(() => runs().some(run => run.devtool))
    expect(runs().find(run => run.devtool)).toMatchObject({ script: `${data}/devtools/1.3.1/node_modules/.bin/devtool`, node: 'login', vars: { v: 'production', nb: 'it\'s "$x"', b: '' } })
  })

  it('installs the newest release of a managed line of Node.js once its checksum matches, then runs with it', async () => {
    publishNode('v24.99.0')
    await runtime.start(devtoolLauncher({ node: '24' }), 'v24.99.0')
    trackGroup()
    await waitUntil(() => runs().some(run => run.devtool))
    expect(runs().find(run => run.devtool)?.node).toBe('v24.99.0')
    expect(log()).toContain(`Installing Node.js v24.99.0 in ${data}/node/v24.99.0`)
    expect(installed('node')).toEqual(['v24.99.0'])
  })

  it('refuses a download of Node.js that does not match its checksum', async () => {
    publishNode('v24.99.0', true)
    await runtime.start(devtoolLauncher({ node: '24' }), 'v24.99.0')
    await waitUntil(() => log().includes('Node.js 24 is not installed and could not be: check the connection to nodejs.org, then start again.'))
    expect(log()).toContain('The download of Node.js v24.99.0 does not match its checksum.')
    expect(installed('node')).toEqual([])
    expect(runs()).toEqual([])
  })

  it('runs the newest installed release of a managed line when the newest published one is unknown or cannot be downloaded', async () => {
    for (const release of ['v24.9.0', 'v24.10.0', 'v26.0.0']) {
      writeNode(path.join(data, 'node', release, 'bin', 'node'), release)
    }
    await runtime.start(devtoolLauncher({ node: '24' }), null)
    trackGroup()
    await waitUntil(() => runs().some(run => run.devtool))
    expect(runs().find(run => run.devtool)?.node).toBe('v24.10.0')
    expect(await runtime.stop('demo')).toBe('stopped')

    await runtime.start(devtoolLauncher({ node: '24' }), 'v24.11.0')
    trackGroup()
    await waitUntil(() => runs().filter(run => run.devtool).length === 2)
    expect(log()).toContain('Node.js v24.11.0 could not be installed.')
    expect(runs().filter(run => run.devtool).at(-1)?.node).toBe('v24.10.0')
  })

  it('lists the installed versions and removes those no process runs', async () => {
    await runtime.start(devtoolLauncher())
    const group = trackGroup()
    await waitUntil(() => runs().some(run => run.devtool))
    mkdirSync(path.join(data, 'devtools', 'not-a-version'))
    expect(await listInstalls(runtime, 'devtool')).toEqual(['1.3.1'])
    expect(await listInstalls(runtime, 'node')).toEqual([])

    expect(await removeInstall(runtime, 'devtool', '1.3.1')).toBe('in-use')
    expect(installed('devtools')).toContain('1.3.1')
    expect(await runtime.stop('demo')).toBe('stopped')
    await waitUntil(() => !alive(-group))
    expect(await removeInstall(runtime, 'devtool', '1.3.1')).toBe('removed')
    expect(installed('devtools')).toEqual(['not-a-version'])
    expect(await removeInstall(runtime, 'devtool', '1.3.1')).toBe('missing')
    await expect(removeInstall(runtime, 'devtool', '../x')).rejects.toThrow('unknown version')
  })

  it('tells which folder to delete when an installed version lost its program, never installing over it', async () => {
    mkdirSync(path.join(data, 'devtools', '1.3.1', 'node_modules'), { recursive: true })
    await runtime.start(devtoolLauncher())
    await waitUntil(() => log().includes(`The devtool 1.3.1 in ${data}/devtools/1.3.1 is not a working install: delete that folder, then start again.`))
    expect(runs()).toEqual([])
  })

  it('tells when a removed version leaves files it could not delete', async () => {
    const locked = path.join(data, 'devtools', '1.0.0', 'locked')
    mkdirSync(locked, { recursive: true })
    writeFileSync(path.join(locked, 'file'), '')
    chmodSync(locked, 0o500)
    try {
      await expect(removeInstall(runtime, 'devtool', '1.0.0')).rejects.toThrow('the version is no longer installed, but some of its files could not be deleted')
      expect(await listInstalls(runtime, 'devtool')).toEqual([])
    } finally {
      execFileSync('chmod', ['-R', 'u+rwx', path.join(data, 'devtools')])
    }
  })

  it('lists the node program of the login shell and those of version managers', async () => {
    writeNode(path.join(folders.home, '.nvm', 'versions', 'node', 'v24.1.0', 'bin', 'node'), 'nvm', 'v24.1.0')
    writeNode(path.join(folders.home, '.volta', 'tools', 'image', 'node', '26.0.0', 'bin', 'node'), 'volta', 'v26.0.0')
    const programs = await listNodePrograms(runtime)
    expect(programs.login).toEqual({ path: path.join(folders.bin, 'node'), version: process.version })
    expect(programs.system).toEqual(expect.arrayContaining([
      { path: `${folders.home}/.nvm/versions/node/v24.1.0/bin/node`, version: 'v24.1.0' },
      { path: `${folders.home}/.volta/tools/image/node/26.0.0/bin/node`, version: 'v26.0.0' }
    ]))
  })
})
