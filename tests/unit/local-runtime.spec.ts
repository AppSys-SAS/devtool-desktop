import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { LocalRuntime, loginShell, parseStatus } from '../../src/main/launchers/runtime'
import { POSIX, type TempFolders, alive, launcher, tempFolders, waitUntil, writeFakeDevtool, writeProgram } from './helpers'

let folders: TempFolders
let runtime: LocalRuntime
let env: NodeJS.ProcessEnv
let fakeLog: string
const groups: number[] = []

/**
 * Reads the JSON lines logged by the fake devtool.
 * @returns The lines that are JSON.
 */
function fakeRuns (): { args: string[], cwd: string, foo: string | null, launch: string | null, pid: number }[] {
  if (!existsSync(fakeLog)) {
    return []
  }
  return readFileSync(fakeLog, 'utf8').split('\n').filter(line => line.startsWith('{')).map(line => JSON.parse(line) as ReturnType<typeof fakeRuns>[number])
}

/**
 * Reads the pid file of the launcher.
 * @returns Its lines, null when missing.
 */
function pidFile (): string[] | null {
  const file = path.join(folders.state, 'demo.pid')
  return existsSync(file) ? readFileSync(file, 'utf8').split('\n') : null
}

beforeEach(() => {
  folders = tempFolders()
  writeFakeDevtool(folders.bin)
  fakeLog = path.join(folders.root, 'fake.log')
  env = { PATH: `${folders.bin}:/usr/bin:/bin`, HOME: folders.home, SHELL: '/bin/sh', FAKE_LOG: fakeLog, LANG: 'C' }
  runtime = new LocalRuntime(folders.state, env, folders.home, { graceMs: 1500, pollMs: 100 })
})

afterEach(() => {
  for (const group of groups.splice(0)) {
    if (alive(-group)) {
      process.kill(-group, 'SIGKILL')
    }
  }
  folders.dispose()
})

describe.runIf(POSIX)('LocalRuntime', () => {
  it('starts the command in its own process group through the login shell and stops it with SIGINT', async () => {
    const project = path.join(folders.root, 'project')
    mkdirSync(project)
    await runtime.start(launcher({ folder: project, env: { FOO: 'bar' }, ports: { server: 6740, dns: 5300 } }))
    const [group] = pidFile() ?? []
    groups.push(Number(group))
    await waitUntil(() => fakeRuns().length === 1)
    const [run] = fakeRuns()
    expect(run).toMatchObject({ args: ['--server-port', '6740', '--dns-port', '5300'], cwd: project, foo: 'bar', launch: null })
    expect(run?.pid).toBe(Number(group))

    const states = await runtime.status(['demo'])
    expect(states?.get('demo')).toMatchObject({ running: true })
    expect(states?.get('demo')?.startedAt).toBeGreaterThan(Date.now() - 60_000)
    await waitUntil(() => readFileSync(path.join(folders.state, 'demo.log'), 'utf8').includes('fake started'))

    expect(await runtime.stop('demo')).toBe('stopped')
    expect(readFileSync(fakeLog, 'utf8')).toContain('INT\n')
    await waitUntil(() => !alive(-Number(group)), 2000)
    expect(pidFile()).toBeNull()
    expect((await runtime.status(['demo']))?.get('demo')?.running).toBe(false)
  })

  it('starts the command in the environment of a terminal when the application runs from an AppImage', async () => {
    const image = path.join(folders.root, '.mount_devtool')
    const seen = path.join(folders.root, 'seen')
    const appImage = new LocalRuntime(folders.state, {
      ...env,
      APPDIR: image,
      APPIMAGE: path.join(folders.root, 'devtool.AppImage'),
      PATH: `${image}:${image}/usr/sbin:${env.PATH ?? ''}`,
      LD_LIBRARY_PATH: `${image}/usr/lib`,
      XDG_DATA_DIRS: `${image}/usr/share/:/usr/share/gnome:/usr/local/share/:/usr/share/`
    }, folders.home, { graceMs: 1500, pollMs: 100 })
    await appImage.start(launcher({
      folder: folders.root,
      command: ['/bin/sh', '-c', 'printf "%s|%s|%s|%s" "$PATH" "${LD_LIBRARY_PATH-unset}" "$XDG_DATA_DIRS" "${APPDIR-unset}" > "$0.tmp"; mv "$0.tmp" "$0"; sleep 30', seen]
    }))
    groups.push(Number(pidFile()?.[0]))
    await waitUntil(() => existsSync(seen))
    const [searchPath, libraryPath, dataFolders, appDir] = readFileSync(seen, 'utf8').split('|')
    expect(searchPath?.split(':')).toContain(folders.bin)
    expect(searchPath?.split(':').filter(folder => folder.startsWith(image))).toEqual([])
    expect([libraryPath, appDir]).toEqual(['unset', 'unset'])
    expect(dataFolders?.split(':').filter(folder => folder.startsWith(image))).toEqual([])
    expect(dataFolders?.split(':')).toEqual(expect.arrayContaining(['/usr/share/gnome', '/usr/local/share/', '/usr/share/']))
  })

  it('kills a group that ignores SIGINT once the grace period is over', async () => {
    await runtime.start(launcher({ folder: folders.root, env: { FAKE_IGNORE_INT: '1' } }))
    const group = Number(pidFile()?.[0])
    groups.push(group)
    await waitUntil(() => fakeRuns().length === 1)
    const started = Date.now()
    expect(await runtime.stop('demo')).toBe('killed')
    expect(Date.now() - started).toBeGreaterThanOrEqual(1400)
    expect(readFileSync(fakeLog, 'utf8')).toContain('INT ignored')
    await waitUntil(() => !alive(-group), 2000)
    expect(pidFile()).toBeNull()
  })

  it('does not start a launcher twice', async () => {
    await runtime.start(launcher({ folder: folders.root }))
    groups.push(Number(pidFile()?.[0]))
    await runtime.start(launcher({ folder: folders.root }))
    await waitUntil(() => fakeRuns().length === 1)
    await sleep(300)
    expect(fakeRuns()).toHaveLength(1)
  })

  it('runs the command through fnm with the version file of the folder when fnm is installed', async () => {
    const project = path.join(folders.root, 'pinned')
    mkdirSync(project)
    writeFileSync(path.join(project, '.nvmrc'), '24\n')
    writeProgram(path.join(folders.bin, 'fnm'), `#!/bin/sh
printf '%s\\n' "$*" >> "$FAKE_LOG.fnm"
while [ "$1" != "--" ]; do shift; done
shift
exec "$@"
`)
    await runtime.start(launcher({ folder: project, command: ['fakedev', 'dev'], env: { v: 'kept', f: 'kept', g: 'kept' } }))
    groups.push(Number(pidFile()?.[0]))
    await waitUntil(() => fakeRuns().length === 1)
    expect(readFileSync(`${fakeLog}.fnm`, 'utf8')).toBe(`exec --using=${project}/.nvmrc -- fakedev dev\n`)
    expect(fakeRuns()[0]?.args).toEqual(['dev'])
  })

  it('passes folders and arguments holding quotes, dollars, spaces and new lines untouched', async () => {
    const folder = path.join(folders.home, 'it\'s a "dir" $HOME `x`\nnext')
    mkdirSync(folder, { recursive: true })
    const args = ['it\'s', '"quoted"', '$HOME', '$(touch pwned)', '`touch pwned`', 'a; touch pwned', 'line\nbreak', '', '\\']
    await runtime.start(launcher({ folder: `~/${path.basename(folder)}`, command: ['fakedev', ...args], env: { FOO: '\'$(touch pwned)"' } }))
    groups.push(Number(pidFile()?.[0]))
    await waitUntil(() => fakeRuns().length === 1)
    const [run] = fakeRuns()
    expect(run?.args).toEqual(args)
    expect(run?.cwd).toBe(folder)
    expect(run?.foo).toBe('\'$(touch pwned)"')
    expect(existsSync(path.join(folder, 'pwned'))).toBe(false)
    expect(existsSync(path.join(folders.home, 'pwned'))).toBe(false)
  })

  it('never signals a group that reused the number of a recorded one', async () => {
    const other = spawn('/bin/sleep', ['30'], { detached: true, stdio: 'ignore' })
    const pid = other.pid!
    groups.push(pid)
    writeFileSync(path.join(folders.state, 'demo.pid'), `${pid}\n${Math.floor(Date.now() / 1000)}\nMon Jan  1 00:00:00 2001\n`)

    expect((await runtime.status(['demo']))?.get('demo')).toMatchObject({ running: false, group: null })
    expect(await runtime.stop('demo')).toBe('not-running')
    expect(alive(pid)).toBe(true)
    expect(pidFile()).toBeNull()
  })

  it.each([
    ['a group that is gone', '999999\n0\n\n'],
    ['group 0, the group of the caller', '0\n1\n\n'],
    ['group 1, every process', '1\n1\n\n'],
    ['a group with leading zeros', '00\n1\n\n'],
    ['a negative group', '-1\n1\n\n'],
    ['a command', '1; touch pwned\n']
  ])('never signals the group of a pid file holding %s', async (_label, content) => {
    writeFileSync(path.join(folders.state, 'demo.pid'), content)
    expect((await runtime.status(['demo']))?.get('demo')?.running).toBe(false)
    expect(await runtime.stop('demo')).toBe('not-running')
    expect(pidFile()).toBeNull()
    expect(existsSync(path.join(folders.state, 'pwned'))).toBe(false)
  })

  it('reports a login shell that ends before running the command as exited, whatever an older run left', async () => {
    const shell = writeProgram(path.join(folders.bin, 'bash'), '#!/bin/sh\necho "profile failed" >&2\nexit 3\n')
    const broken = new LocalRuntime(folders.state, { ...env, SHELL: shell }, folders.home, { graceMs: 1500, pollMs: 100 })
    writeFileSync(path.join(folders.state, 'demo.pid'), `999999\n${Math.floor(Date.now() / 1000) - 3600}\n\n`)
    await broken.start(launcher({ folder: folders.root }))
    const state = (await broken.status(['demo']))?.get('demo')
    expect(state?.running).toBe(false)
    expect(state?.exitedAt).toBeGreaterThan(Date.now() - 60_000)
    expect(readFileSync(path.join(folders.state, 'demo.log'), 'utf8')).toContain('profile failed')
  })

  it('fails a start that cannot record its process group', async () => {
    mkdirSync(path.join(folders.state, 'demo.pid.tmp'))
    await expect(runtime.start(launcher({ folder: folders.root }))).rejects.toThrow('The command ended before recording its process group')
    expect(fakeRuns()).toEqual([])
  })

  it('stops a launcher whose login profile never ends', async () => {
    writeFileSync(path.join(folders.home, '.profile'), 'sleep 600\n')
    const started = Date.now()
    await runtime.start(launcher({ folder: folders.root }))
    expect(Date.now() - started).toBeLessThan(10_000)
    const group = Number(pidFile()?.[0])
    groups.push(group)
    expect((await runtime.status(['demo']))?.get('demo')).toMatchObject({ running: true, group })
    expect(await runtime.stop('demo')).not.toBe('not-running')
    await waitUntil(() => !alive(-group), 2000)
    expect(fakeRuns()).toEqual([])
  })

  it('reads the times of a host on the clock of the application', () => {
    const states = parseStatus('@now 1000\ndemo running 990 4242\nother exited 995\n', ['demo', 'other', 'gone'], 2_000_000)
    expect(states.get('demo')).toEqual({ running: true, startedAt: 1_990_000, group: 4242, exitedAt: null })
    expect(states.get('other')).toEqual({ running: false, startedAt: null, group: null, exitedAt: 1_995_000 })
    expect(states.get('gone')).toEqual({ running: false, startedAt: null, group: null, exitedAt: null })
  })

  it('reports a start that cannot run as exited, its error in the log', async () => {
    await runtime.start(launcher({ folder: path.join(folders.root, 'missing') }))
    const state = (await runtime.status(['demo']))?.get('demo')
    expect(state?.running).toBe(false)
    expect(state?.exitedAt).toBeGreaterThan(Date.now() - 60_000)
    expect(readFileSync(path.join(folders.state, 'demo.log'), 'utf8')).toMatch(/missing/)
  })
})

describe('loginShell', () => {
  it('uses $SHELL, then the account shell, then /bin/sh', () => {
    expect(loginShell({ SHELL: '/bin/sh' }, '/bin/zsh')).toBe('/bin/sh')
    expect(loginShell({ SHELL: 'relative/sh' }, '/bin/sh')).toBe('/bin/sh')
    expect(loginShell({ SHELL: '/does/not/exist' }, null)).toBe('/bin/sh')
  })

  it.runIf(POSIX)('replaces a shell that may not run a command as a login shell, such as csh or nushell, by /bin/sh', () => {
    for (const name of ['tcsh', 'csh', 'nu', 'pwsh']) {
      const shell = writeProgram(path.join(folders.bin, name), '#!/bin/sh\n')
      expect(loginShell({ SHELL: shell }, null)).toBe('/bin/sh')
      expect(loginShell({}, shell)).toBe('/bin/sh')
    }
    const zsh = writeProgram(path.join(folders.bin, 'zsh'), '#!/bin/sh\n')
    expect(loginShell({ SHELL: zsh }, null)).toBe(zsh)
  })
})
