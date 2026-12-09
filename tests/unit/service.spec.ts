import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { LauncherStatus } from '../../src/shared/api'
import { contentStamp } from '../../src/main/launchers/config-file'
import { LauncherService, type LauncherServiceOptions, carryMatches, matchLaunchers } from '../../src/main/launchers/service'
import { WslClient } from '../../src/main/wsl'
import { POSIX, type TempFolders, alive, tempFolders, waitUntil, writeFakeDevtool, writeProgram } from './helpers'

describe('matchLaunchers', () => {
  it('matches the devtools whose process belongs to the process group of a launcher of the same host', () => {
    const launchers = [{ slug: 'a', host: 'local', group: 100 }, { slug: 'b', host: 'wsl:Ubuntu', group: 200 }, { slug: 'c', host: 'local', group: null }]
    const candidates = [
      { key: 'local|a|1', host: 'local', group: 100 },
      { key: 'local|other|2', host: 'local', group: 300 },
      { key: 'local|unknown|3', host: 'local', group: null },
      { key: 'wsl:Ubuntu|b|4', host: 'wsl:Ubuntu', group: 200 },
      { key: 'wsl:Debian|b|5', host: 'wsl:Debian', group: 200 }
    ]
    expect(matchLaunchers(launchers, candidates)).toEqual(new Map([['local|a|1', 'a'], ['wsl:Ubuntu|b|4', 'b']]))
  })
})

describe('carryMatches', () => {
  it('keeps the launcher of a devtool while the launcher holds it, even before the devtool is seen gone', () => {
    const previous = new Map([['local|a|1', 'a'], ['local|b|2', 'b'], ['local|c|3', 'c']])
    const current = new Map([['local|c|3', 'c']])
    const held = new Set(['a', 'c'])
    expect(carryMatches(previous, current, slug => held.has(slug), () => true)).toEqual(new Map([['local|c|3', 'c'], ['local|a|1', 'a']]))
  })

  it('drops the kept launcher once that launcher runs another devtool', () => {
    const previous = new Map([['local|old|1', 'a']])
    const current = new Map([['local|new|2', 'a']])
    expect(carryMatches(previous, current, () => true, () => true)).toEqual(current)
  })

  it('never gives the launcher to another process that took the key of its devtool', () => {
    const previous = new Map([['local|a|1', 'a']])
    expect(carryMatches(previous, new Map(), () => true, () => false)).toEqual(new Map())
  })
})

describe.runIf(POSIX)('LauncherService', () => {
  let folders: TempFolders
  let configFile: string
  let fakeLog: string
  let service: LauncherService
  const others: number[] = []

  /**
   * Creates a launcher service on the temporary folders.
   * @param change The options that differ.
   * @returns The service.
   */
  function createService (change: Partial<LauncherServiceOptions> = {}): LauncherService {
    return new LauncherService({
      configFile,
      stateFolder: folders.state,
      platform: 'darwin',
      env: { PATH: `${folders.bin}:/usr/bin:/bin`, HOME: folders.home, SHELL: '/bin/sh', LANG: 'C' },
      home: folders.home,
      wsl: null,
      timing: { graceMs: 1000, pollMs: 100 },
      intervalMs: 60_000,
      ...change
    })
  }

  /**
   * Reads the states until a launcher has a status.
   * @param status The status.
   * @param target The service.
   * @returns Resolves once the launcher has it.
   */
  async function waitForStatus (status: LauncherStatus, target: LauncherService = service): Promise<void> {
    await waitUntil(async () => {
      await target.refresh()
      return target.list()[0]?.status === status
    })
  }

  /**
   * Reads the process group recorded for the launcher.
   * @returns The group.
   */
  function recordedGroup (): number {
    return Number(readFileSync(path.join(folders.state, 'demo.pid'), 'utf8').split('\n')[0])
  }

  beforeEach(() => {
    folders = tempFolders()
    writeFakeDevtool(folders.bin)
    configFile = path.join(folders.root, 'config.yml')
    fakeLog = path.join(folders.root, 'fake.log')
    service = createService()
  })

  afterEach(() => {
    service.dispose()
    if (existsSync(path.join(folders.state, 'demo.pid')) && alive(-recordedGroup())) {
      process.kill(-recordedGroup(), 'SIGKILL')
    }
    for (const pid of others.splice(0)) {
      if (alive(pid)) {
        process.kill(pid, 'SIGKILL')
      }
    }
    folders.dispose()
  })

  it('reads the configuration, then starts and stops a launcher without reporting a failure', async () => {
    writeFileSync(configFile, `launchers:\n  demo:\n    name: Demo\n    folder: ${folders.root}\n    command: [fakedev]\n    env: { FAKE_LOG: ${fakeLog} }\n  inside:\n    folder: /x\n    command: [x]\n    wsl: Ubuntu\n`)
    await service.refresh()
    expect(service.list()).toEqual([
      { slug: 'demo', label: 'Demo', host: 'local', hostLabel: 'Local', status: 'stopped', message: null },
      { slug: 'inside', label: 'inside', host: 'wsl:Ubuntu', hostLabel: 'Ubuntu (WSL)', status: 'unavailable', message: 'Runs inside WSL, on Windows only.' }
    ])

    const statuses: string[] = []
    service.on('change', () => statuses.push(service.list()[0]!.status))
    await service.startLauncher('demo')
    expect(statuses).toContain('starting')
    await waitForStatus('running')
    expect(service.isHeld('demo')).toBe(true)

    await service.stopLauncher('demo')
    await service.refresh()
    expect(service.list()[0]).toMatchObject({ status: 'stopped', message: null })
    expect(service.isHeld('demo')).toBe(false)
    await service.startLauncher('inside')
    expect(service.list()[1]?.status).toBe('unavailable')
  })

  it('reports a command that exits right after starting', async () => {
    writeFileSync(configFile, `launchers:\n  demo:\n    folder: ${folders.root}\n    command: ['false']\n`)
    await service.refresh()
    await service.startLauncher('demo')
    await waitUntil(async () => {
      await service.refresh()
      return service.list()[0]?.message !== null
    })
    expect(service.list()[0]).toMatchObject({ status: 'stopped', message: 'The command exited right after starting: see its logs.' })
  })

  it('shows a start that failed as stopped with its reason, so that it can be started again', async () => {
    writeFileSync(configFile, `launchers:\n  demo:\n    folder: ${folders.root}\n    command: [fakedev]\n`)
    const shell = writeProgram(path.join(folders.bin, 'bash'), '#!/bin/sh\nexit 3\n')
    const broken = createService({ env: { PATH: `${folders.bin}:/usr/bin:/bin`, HOME: folders.home, SHELL: shell, LANG: 'C' } })
    await broken.refresh()
    const started: string[] = []
    broken.on('started', slug => started.push(slug))
    await broken.startLauncher('demo')
    expect(started).toEqual(['demo'])
    await waitForStatus('stopped', broken)
    expect(broken.list()[0]).toMatchObject({ status: 'stopped', message: 'The command exited right after starting: see its logs.' })
  })

  it('keeps a running launcher that the file no longer holds until it is stopped', async () => {
    writeFileSync(configFile, `launchers:\n  demo:\n    folder: ${folders.root}\n    command: [fakedev]\n    env: { FAKE_LOG: ${fakeLog} }\n`)
    await service.refresh()
    await service.startLauncher('demo')
    await waitForStatus('running')
    writeFileSync(configFile, 'launchers:\n  other:\n    folder: /x\n    command: [x]\n')
    await service.refresh()
    expect(service.list().map(item => [item.slug, item.status])).toEqual([['other', 'stopped'], ['demo', 'running']])
    expect(service.list()[1]?.message).toContain('stays here until stopped')
    expect(service.isHeld('demo')).toBe(true)
    expect(await service.restartLauncher('demo')).toContain('stop it instead of restarting it')
    expect(service.list()[1]?.status).toBe('running')
    expect((await service.save([], contentStamp(readFileSync(configFile, 'utf8')))).saved).toBe(true)
    expect(await service.stopLauncher('demo')).toBeNull()
    expect(existsSync(path.join(folders.state, 'demo.pid'))).toBe(false)
    expect(service.list()).toEqual([])
  })

  it('drops a kept launcher once stopped while the file does not parse, and hides a key differing only by case', async () => {
    writeFileSync(configFile, `launchers:\n  demo:\n    folder: ${folders.root}\n    command: [fakedev]\n    env: { FAKE_LOG: ${fakeLog} }\n`)
    await service.refresh()
    await service.startLauncher('demo')
    await waitForStatus('running')
    writeFileSync(configFile, 'launchers:\n  Demo:\n    folder: /x\n    command: [x]\n')
    await service.refresh()
    expect(service.list().map(item => item.slug)).toEqual(['demo'])
    writeFileSync(configFile, 'launchers: [\n')
    await service.refresh()
    const changes: number[] = []
    service.on('change', () => changes.push(1))
    expect(await service.stopLauncher('demo')).toBeNull()
    expect(service.list().map(item => item.slug)).toEqual(['Demo'])
    expect(changes.length).toBeLessThan(10)
  })

  it('clears the failure of a launcher once its command is seen running again', async () => {
    writeFileSync(configFile, `launchers:\n  demo:\n    folder: ${folders.root}\n    command: [fakedev]\n    env: { FAKE_LOG: ${fakeLog} }\n`)
    await service.refresh()
    await service.startLauncher('demo')
    await waitForStatus('running')
    await waitUntil(() => existsSync(fakeLog))
    process.kill(-recordedGroup(), 'SIGINT')
    await waitForStatus('stopped')
    expect(service.list()[0]?.message).not.toBeNull()
    const other = spawn('/bin/sleep', ['30'], { detached: true, stdio: 'ignore' })
    others.push(other.pid!)
    writeFileSync(path.join(folders.state, 'demo.pid'), `${other.pid}\n${Math.floor(Date.now() / 1000)}\n\n`)
    await waitForStatus('running')
    expect(service.list()[0]?.message).toBeNull()
  })

  it('tells when the state of a launcher could not be read', async () => {
    const wsl = writeProgram(path.join(folders.bin, 'wsl.exe'), '#!/bin/sh\nexit 1\n')
    const windows = createService({ platform: 'win32', wsl: new WslClient(wsl, { PATH: '/usr/bin:/bin' }) })
    writeFileSync(configFile, 'launchers:\n  demo:\n    folder: /x\n    command: [x]\n    wsl: Ubuntu\n')
    await windows.refresh()
    expect(windows.list()[0]).toMatchObject({ status: 'stopped', message: 'Its state could not be read: it is shown as last read.' })
  })

  it('reports a command that exits on its own once running', async () => {
    writeFileSync(configFile, `launchers:\n  demo:\n    folder: ${folders.root}\n    command: [fakedev]\n    env: { FAKE_LOG: ${fakeLog} }\n`)
    await service.refresh()
    await service.startLauncher('demo')
    await waitForStatus('running')
    await waitUntil(() => existsSync(fakeLog))
    process.kill(-recordedGroup(), 'SIGINT')
    await waitForStatus('stopped')
    expect(service.list()[0]?.message).toBe('The command ended outside the application: see its logs.')
  })

  it('keeps a devtool matched to its launcher while the launcher is stopping it, its group already gone', async () => {
    writeFileSync(configFile, `launchers:\n  demo:\n    folder: ${folders.root}\n    command: [fakedev]\n    env: { FAKE_LOG: ${fakeLog} }\n`)
    const slow = createService({ timing: { graceMs: 3000, pollMs: 1500 } })
    await slow.refresh()
    await slow.startLauncher('demo')
    await waitForStatus('running', slow)
    await waitUntil(() => existsSync(fakeLog))
    const group = recordedGroup()
    const candidates = [{ key: 'local|demo|6740', host: 'local', group }]
    expect(slow.match(candidates).get('local|demo|6740')).toBe('demo')
    const stopping = slow.stopLauncher('demo')
    await waitUntil(() => !alive(-group))
    await slow.refresh()
    expect(slow.list()[0]?.status).toBe('stopping')
    expect(slow.match(candidates).get('local|demo|6740')).toBe('demo')
    expect(slow.isHeld('demo')).toBe(true)
    await stopping
    expect(slow.match(candidates).size).toBe(0)
  })

  it('refuses to remove a running launcher from the configuration', async () => {
    writeFileSync(configFile, `launchers:\n  demo:\n    folder: ${folders.root}\n    command: [fakedev]\n    env: { FAKE_LOG: ${fakeLog} }\n`)
    await service.refresh()
    await service.startLauncher('demo')
    await waitForStatus('running')
    expect(await service.save([], contentStamp(readFileSync(configFile, 'utf8')))).toEqual({ saved: false, problems: [{ path: 'launchers.demo', message: 'it is running: stop it before removing or renaming it' }] })
    expect(readFileSync(configFile, 'utf8')).toContain('demo:')
  })

  it('runs the actions on a launcher one after the other', async () => {
    writeFileSync(configFile, `launchers:\n  demo:\n    folder: ${folders.root}\n    command: [fakedev]\n    env: { FAKE_LOG: ${fakeLog} }\n`)
    await service.refresh()
    await Promise.all([service.startLauncher('demo'), service.restartLauncher('demo'), service.stopLauncher('demo')])
    expect(service.list()[0]?.status).toBe('stopped')
    expect(existsSync(path.join(folders.state, 'demo.pid'))).toBe(false)
  })

  it('keeps the failure of an action as the message of the launcher', async () => {
    writeFileSync(configFile, `launchers:\n  demo:\n    folder: ${folders.root}\n    command: [fakedev]\n`)
    writeFileSync(path.join(folders.state, 'not-a-folder'), '')
    const broken = createService({ stateFolder: path.join(folders.state, 'not-a-folder') })
    await broken.refresh()
    await broken.startLauncher('demo')
    expect(broken.list()[0]?.message).toMatch(/EEXIST|ENOTDIR|could not be read/)
  })

  it('reads the configuration again when the file changes, keeping the launchers while its YAML is broken', async () => {
    await service.refresh()
    expect(service.list()).toEqual([])
    writeFileSync(configFile, 'launchers:\n  a:\n    folder: /x\n    command: [x]\n')
    await service.refresh()
    expect(service.list().map(item => item.slug)).toEqual(['a'])
    writeFileSync(configFile, 'launchers: [\n')
    await service.refresh()
    expect(service.list().map(item => item.slug)).toEqual(['a'])
    expect(service.config.problems).toHaveLength(1)
    expect(service.config.editable).toBe(false)
  })

  it('lists the versions it installed with the launchers using them, and removes only unused ones', async () => {
    const data = path.join(folders.root, 'data')
    for (const folder of ['devtools/1.3.1', 'devtools/1.2.0', 'node/v24.1.0', 'node/v24.2.0', 'node/v26.0.0']) {
      mkdirSync(path.join(data, folder), { recursive: true })
    }
    const installs = createService({ dataFolder: data })
    writeFileSync(configFile, 'launchers:\n  a:\n    name: Main\n    type: devtool\n    version: 1.3.1\n    configFolder: /c\n    node: 24\n  b:\n    type: devtool\n    version: 1.3.1\n    configFolder: /c\n')
    await installs.refresh()
    expect(await installs.installs()).toEqual([{
      host: 'local',
      hostLabel: 'Local',
      error: null,
      installs: [
        { kind: 'devtool', version: '1.3.1', usedBy: ['Main', 'b'] },
        { kind: 'devtool', version: '1.2.0', usedBy: [] },
        { kind: 'node', version: 'v26.0.0', usedBy: [] },
        { kind: 'node', version: 'v24.2.0', usedBy: ['Main'] },
        { kind: 'node', version: 'v24.1.0', usedBy: [] }
      ]
    }])
    await expect(installs.removeInstall('local', 'devtool', '1.3.1')).rejects.toThrow('The devtool 1.3.1 is used by Main, b: change their settings first.')
    await expect(installs.removeInstall('local', 'node', 'v24.2.0')).rejects.toThrow('Node.js v24.2.0 is used by Main: change their settings first.')
    await expect(installs.removeInstall('wsl:Ubuntu', 'node', 'v24.1.0')).rejects.toThrow('Runs inside WSL, on Windows only.')
    await expect(installs.removeInstall('local', 'node', '1.2.0')).rejects.toThrow('Unknown version.')
    await installs.removeInstall('local', 'devtool', '1.2.0')
    await installs.removeInstall('local', 'node', 'v24.1.0')
    expect(readdirSync(path.join(data, 'devtools'))).toEqual(['1.3.1'])
    expect(readdirSync(path.join(data, 'node')).sort()).toEqual(['v24.2.0', 'v26.0.0'])
    installs.dispose()
  })

  it('rejects the choices of a machine where launchers cannot run, instead of throwing', async () => {
    const windows = createService({ platform: 'win32' })
    let installed: Promise<unknown> | null = null
    let programs: Promise<unknown> | null = null
    expect(() => {
      installed = windows.installedVersions('', 'devtool')
      programs = windows.nodePrograms('')
    }).not.toThrow()
    await expect(installed).rejects.toThrow('On Windows, set wsl to the WSL distribution that runs it.')
    await expect(programs).rejects.toThrow('On Windows, set wsl to the WSL distribution that runs it.')
  })

  it('never reports a launcher of another platform as running', async () => {
    const windows = createService({ platform: 'win32' })
    writeFileSync(configFile, 'launchers:\n  a:\n    folder: /x\n    command: [x]\n  b:\n    folder: /x\n    command: [x]\n    wsl: Ubuntu\n')
    await windows.refresh()
    expect(windows.list().map(item => [item.status, item.message])).toEqual([
      ['unavailable', 'On Windows, set wsl to the WSL distribution that runs it.'],
      ['unavailable', 'wsl.exe is not available.']
    ])
  })
})
