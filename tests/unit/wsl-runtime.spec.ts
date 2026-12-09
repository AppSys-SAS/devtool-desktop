import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { WslHostSource, readGroups } from '../../src/main/hosts'
import { listInstalls } from '../../src/main/launchers/installs'
import { WslRuntime } from '../../src/main/launchers/runtime'
import { wslShellArgs } from '../../src/main/launchers/scripts'
import { WslClient } from '../../src/main/wsl'
import { POSIX, type TempFolders, alive, devtoolLauncher, launcher, tempFolders, waitUntil, writeFakeDevtool, writeFakeDevtoolScript, writeNode, writeNpm, writeProgram } from './helpers'

let folders: TempFolders
let wslLog: string
let fakeLog: string
let client: WslClient
let env: NodeJS.ProcessEnv
let distroList: string
let runtime: WslRuntime
const groups: number[] = []

/**
 * Sets the distributions the fake `wsl.exe` lists as running.
 * @param list The listing, one name per line.
 */
function setRunningDistros (list: string): void {
  writeFileSync(distroList, list)
}

/**
 * Lists the calls made to the fake `wsl.exe`.
 * @returns The arguments of each call.
 */
function wslCalls (): string[][] {
  return existsSync(wslLog) ? readFileSync(wslLog, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as string[]) : []
}

/**
 * Gives the state folder the WSL scripts resolve from the fake distribution's home.
 * @returns The folder.
 */
function wslState (): string {
  return path.join(folders.home, '.local', 'state', 'appsys', 'devtool-desktop')
}

/**
 * Reads the pid file a WSL launch wrote.
 * @returns Its lines, null when missing.
 */
function pidFile (): string[] | null {
  const file = path.join(wslState(), 'demo.pid')
  return existsSync(file) ? readFileSync(file, 'utf8').split('\n') : null
}

/**
 * Lists the `tail` processes following a file.
 * @param file The file.
 * @returns Their command lines.
 */
function tailsOf (file: string): string[] {
  return execFileSync('ps', ['-A', '-o', 'args='], { encoding: 'utf8' }).split('\n').filter(line => line.startsWith('tail ') && line.includes(file))
}

beforeEach(() => {
  folders = tempFolders()
  wslLog = path.join(folders.root, 'wsl.log')
  fakeLog = path.join(folders.root, 'fake.log')
  writeFakeDevtool(folders.bin)
  writeProgram(path.join(folders.bin, 'setsid'), `#!${process.execPath}
const { spawn } = require('node:child_process')
const args = process.argv.slice(2)
if (args[0] !== '-w') {
  process.exit(64)
}
const child = spawn(args[1], args.slice(2), { detached: true, stdio: 'inherit' })
child.on('exit', code => process.exit(code ?? 1))
`)
  const wsl = writeProgram(path.join(folders.bin, 'wsl.exe'), `#!${process.execPath}
const fs = require('node:fs')
const { spawn } = require('node:child_process')
const args = process.argv.slice(2)
fs.appendFileSync(process.env.FAKE_WSL_LOG, JSON.stringify(args) + '\\n')
if (args[0] === '-l' && process.env.FAKE_WSL_LIST_FAILS) {
  process.stdout.write(Buffer.from('Catastrophic failure\\r\\n', 'utf16le'))
  process.exit(1)
}
if (args[0] === '-l') {
  const list = fs.existsSync(process.env.FAKE_WSL_LIST) ? fs.readFileSync(process.env.FAKE_WSL_LIST, 'utf8') : ''
  process.stdout.write(Buffer.from(list, 'utf16le'))
  process.exit(0)
}
if (args[0] !== '-d' || args[2] !== '-e') {
  process.exit(64)
}
const child = spawn(args[3], args.slice(4), { stdio: 'inherit' })
child.on('exit', code => process.exit(code ?? 1))
`)
  distroList = path.join(folders.root, 'distros')
  setRunningDistros('Ubuntu\r\n')
  env = { PATH: `${folders.bin}:/usr/bin:/bin`, HOME: folders.home, SHELL: '/bin/sh', FAKE_WSL_LOG: wslLog, FAKE_WSL_LIST: distroList, LANG: 'C' }
  client = new WslClient(wsl, env)
  runtime = new WslRuntime('ubuntu', client, { graceMs: 1500, pollMs: 100 })
})

afterEach(() => {
  for (const group of groups.splice(0)) {
    if (alive(-group)) {
      process.kill(-group, 'SIGKILL')
    }
  }
  folders.dispose()
})

describe('wslShellArgs', () => {
  it('sends the script in base64 so that the command line holds no quote', () => {
    const args = wslShellArgs('Ubuntu', 'echo "it\'s $HOME"\n')
    expect(args.slice(0, 5)).toEqual(['-d', 'Ubuntu', '-e', 'sh', '-c'])
    expect(args[5]).toMatch(/^exec 3<&0; echo [A-Za-z0-9+/=]+ \| base64 -d \| sh$/)
  })
})

describe.runIf(POSIX)('WslRuntime', () => {
  it('starts a launcher whose wsl.exe lives as long as the command, then stops its group', async () => {
    const project = path.join(folders.home, 'my project')
    mkdirSync(project)
    await runtime.start(launcher({ folder: '~/my project', command: ['fakedev', '$(touch pwned)', 'it\'s', 'a b', 'line\nbreak'], env: { FAKE_LOG: fakeLog, FOO: 'it\'s "$x"' }, ports: { server: 6740 } }))
    await waitUntil(() => pidFile() !== null && existsSync(fakeLog))
    const [group, start, marker] = pidFile() ?? []
    groups.push(Number(group))
    const [run] = readFileSync(fakeLog, 'utf8').split('\n').filter(line => line.startsWith('{')).map(line => JSON.parse(line) as { args: string[], cwd: string, foo: string, launch: string | null, pid: number })
    expect(run).toMatchObject({ args: ['$(touch pwned)', 'it\'s', 'a b', 'line\nbreak', '--server-port', '6740'], cwd: project, foo: 'it\'s "$x"', launch: null, pid: Number(group) })
    expect(existsSync(path.join(project, 'pwned'))).toBe(false)
    expect(Number(start)).toBeGreaterThan(Date.now() / 1000 - 60)
    expect(marker).not.toBe('')
    expect(wslCalls().find(call => call[0] === '-d')?.slice(0, 5)).toEqual(['-d', 'ubuntu', '-e', 'sh', '-c'])
    await waitUntil(() => readFileSync(path.join(wslState(), 'demo.log'), 'utf8').includes('fake started'))

    const states = await runtime.status(['demo', 'other'])
    expect(states?.get('demo')).toMatchObject({ running: true, group: Number(group), exitedAt: null })
    expect(Math.abs((states?.get('demo')?.startedAt ?? 0) - Number(start) * 1000)).toBeLessThan(1000)
    expect(states?.get('other')).toEqual({ running: false, startedAt: null, group: null, exitedAt: null })

    await runtime.start(launcher({ folder: '~/my project', env: { FAKE_LOG: fakeLog } }))
    await new Promise(resolve => {
      setTimeout(resolve, 500)
    })
    expect(readFileSync(fakeLog, 'utf8').split('\n').filter(line => line.startsWith('{'))).toHaveLength(1)

    expect(await runtime.stop('demo')).toBe('stopped')
    expect(readFileSync(fakeLog, 'utf8')).toContain('INT\n')
    await waitUntil(() => !alive(-Number(group)), 2000)
    expect(pidFile()).toBeNull()
  })

  it('installs the devtool where the settings list it, whatever the login profile sets', async () => {
    const devtoolJs = writeFakeDevtoolScript(path.join(folders.root, 'devtool.js'))
    writeNode(path.join(folders.bin, 'node'), 'login')
    writeNpm(path.join(folders.bin, 'npm'))
    writeFileSync(path.join(folders.home, '.profile'), `PATH='${folders.bin}':"$PATH"\nXDG_DATA_HOME="$HOME/elsewhere"\nexport PATH XDG_DATA_HOME\n`)
    client = new WslClient(path.join(folders.bin, 'wsl.exe'), { ...env, FAKE_DEVTOOL_JS: devtoolJs })
    runtime = new WslRuntime('ubuntu', client, { graceMs: 1500, pollMs: 100 })
    await runtime.start(devtoolLauncher({ env: { FAKE_LOG: fakeLog, XDG_DATA_HOME: '/elsewhere' } }))
    await waitUntil(() => pidFile() !== null && existsSync(fakeLog) && readFileSync(fakeLog, 'utf8').includes('"devtool"'))
    groups.push(Number(pidFile()?.[0]))
    expect(readFileSync(fakeLog, 'utf8')).toContain(`"script":"${folders.home}/.local/share/appsys/devtool-desktop/devtools/1.3.1/node_modules/.bin/devtool"`)
    expect(await listInstalls(runtime, 'devtool')).toEqual(['1.3.1'])
    expect(await runtime.stop('demo')).toBe('stopped')
  })

  it('stops a launcher whose login profile never ends', async () => {
    writeFileSync(path.join(folders.home, '.profile'), 'sleep 600\n')
    await runtime.start(launcher({ folder: '~', env: { FAKE_LOG: fakeLog } }))
    const group = Number(pidFile()?.[0])
    groups.push(group)
    expect((await runtime.status(['demo']))?.get('demo')).toMatchObject({ running: true, group })
    expect(await runtime.stop('demo')).not.toBe('not-running')
    await waitUntil(() => !alive(-group), 2000)
    expect(existsSync(fakeLog)).toBe(false)
  })

  it('kills a group that ignores SIGINT after the grace period', async () => {
    await runtime.start(launcher({ folder: '~', env: { FAKE_LOG: fakeLog, FAKE_IGNORE_INT: '1' } }))
    await waitUntil(() => pidFile() !== null && existsSync(fakeLog))
    const group = Number(pidFile()?.[0])
    groups.push(group)
    expect(await runtime.stop('demo')).toBe('killed')
    await waitUntil(() => !alive(-group), 2000)
  })

  it('never runs anything in a distribution that does not run, checking right before each call', async () => {
    setRunningDistros('Debian\r\n')
    expect((await runtime.status(['demo']))?.get('demo')).toEqual({ running: false, startedAt: null, group: null, exitedAt: null })
    expect(await runtime.stop('demo')).toBe('not-running')
    const chunks: string[] = []
    const follower = runtime.followLogs('demo', text => chunks.push(text))
    await waitUntil(() => chunks.join('').includes('not running'))
    follower.close()
    expect(wslCalls().filter(call => call[0] === '-d')).toEqual([])
    expect(wslCalls().filter(call => call[0] === '-l')).toHaveLength(3)
  })

  it.each([
    ['is missing', () => new WslClient(path.join(folders.root, 'missing', 'wsl.exe'), env)],
    ['fails', () => new WslClient(path.join(folders.bin, 'wsl.exe'), { ...env, FAKE_WSL_LIST_FAILS: '1' })]
  ])('reports the listing of the distributions as unknown, not as none running, when wsl.exe %s', async (_, create) => {
    const broken = new WslRuntime('Ubuntu', create(), { graceMs: 1500, pollMs: 100 })
    expect(await broken.status(['demo'])).toBeNull()
    await expect(broken.stop('demo')).rejects.toThrow('could not be listed')
    const chunks: string[] = []
    const follower = broken.followLogs('demo', text => chunks.push(text))
    await waitUntil(() => chunks.join('').includes('could not be listed'))
    follower.close()
    expect(wslCalls().filter(call => call[0] === '-d')).toEqual([])
  })

  it('never signals a group that reused a recorded number', async () => {
    const other = spawn('/bin/sleep', ['30'], { detached: true, stdio: 'ignore' })
    groups.push(other.pid!)
    mkdirSync(wslState(), { recursive: true })
    writeFileSync(path.join(wslState(), 'demo.pid'), `${other.pid}\n0\nnot the same start\n`)
    expect(await runtime.stop('demo')).toBe('not-running')
    expect(alive(other.pid!)).toBe(true)
  })

  it('follows the log with tail, which ends once the follower is closed', async () => {
    mkdirSync(wslState(), { recursive: true })
    const log = path.join(wslState(), 'demo.log')
    writeFileSync(log, Array.from({ length: 250 }, (_, index) => `line ${index}\n`).join(''))
    let text = ''
    const follower = runtime.followLogs('demo', (chunk, reset) => {
      text = reset ? chunk : text + chunk
    })
    try {
      await waitUntil(() => text.includes('line 249'))
      expect(text.startsWith('line 50\n')).toBe(true)
      writeFileSync(log, 'line 250\n', { flag: 'a' })
      await waitUntil(() => text.includes('line 250'))
      expect(tailsOf(log)).toHaveLength(1)
    } finally {
      follower.close()
    }
    await waitUntil(() => tailsOf(log).length === 0, 3000)
  })
})

describe.runIf(POSIX)('WslHostSource', () => {
  it('lists the devtools of the running distributions, reading only those', async () => {
    const instances = path.join(folders.home, '.local', 'state', 'appsys', 'devtool', 'instances')
    mkdirSync(instances, { recursive: true })
    const instance = { format: 1, pid: process.pid, name: 'demo', displayName: 'Demo', version: '1', serverPort: 6730, uiUrl: 'http://127.0.0.1:6731', localUrl: 'http://127.0.0.1:6731', startedAt: '2026-12-03T00:00:00.000Z' }
    writeFileSync(path.join(instances, `${process.pid}.json`), `${JSON.stringify(instance)}\n`)
    writeFileSync(path.join(instances, '999999.json'), `${JSON.stringify({ ...instance, pid: 999999 })}\n`)
    writeFileSync(path.join(instances, `${process.ppid}.json`), JSON.stringify(instance).slice(0, 30))
    writeFileSync(path.join(instances, `${process.pid}.json.tmp`), 'partial')

    setRunningDistros('docker-desktop\r\nUbuntu\r\ndocker-desktop-data\r\n')
    const source = new WslHostSource(client)
    const hosts = await source.hosts()
    expect(hosts?.map(host => host.id)).toEqual(['wsl:Ubuntu'])
    const groups = await readGroups([process.pid])
    expect(await hosts?.[0]?.list()).toEqual([{
      instance: { pid: process.pid, name: 'demo', displayName: 'Demo', version: '1', serverPort: 6730, uiUrl: 'http://127.0.0.1:6731', localUrl: 'http://127.0.0.1:6731', startedAt: '2026-12-03T00:00:00.000Z' },
      group: groups.get(process.pid)
    }])
    expect(groups.get(process.pid)).toBeGreaterThan(1)

    setRunningDistros('')
    expect(await source.hosts()).toEqual([])
    expect(await hosts?.[0]?.list()).toEqual([])
    expect(wslCalls().filter(call => call[0] === '-d')).toHaveLength(1)
  })

  it('sends SIGINT to a process of the distribution', async () => {
    const source = new WslHostSource(client)
    const [host] = (await source.hosts()) ?? []
    const target = spawn(process.execPath, ['-e', 'process.on("SIGINT", () => process.exit(7)); setInterval(() => {}, 1000)'], { stdio: 'ignore' })
    await new Promise(resolve => {
      setTimeout(resolve, 300)
    })
    const exited = new Promise(resolve => {
      target.on('exit', resolve)
    })
    await host?.interrupt(target.pid!)
    expect(await exited).toBe(7)
  })
})
