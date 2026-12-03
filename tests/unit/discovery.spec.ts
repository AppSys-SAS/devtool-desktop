import { type ChildProcess, spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Discovery } from '../../src/main/discovery'
import { LocalHostSource, readGroups } from '../../src/main/hosts'
import { fetchIcon, probeIdentity } from '../../src/main/identity'
import { POSIX, type TempFolders, tempFolders } from './helpers'

/** A fake devtool server whose answers the test changes. */
interface FakeServer {
  port: number
  /** The pid, start time and interface addresses it answers, the pid null to never answer, with the HTTP status. */
  answer: { pid: number | null, startedAt: string, status: number, uiUrl: string, localUrl: string }
  /** Stops the server, its connections included. */
  close: () => Promise<void>
}

let folders: TempFolders
let folder: string
const servers: FakeServer[] = []
const sleepers: ChildProcess[] = []

/** Start time written in the instance files and answered by the fake servers unless a test changes it. */
const STARTED_AT = '2026-12-03T09:00:00.000Z'

/**
 * Starts a fake devtool server on a free port.
 * @param pid The pid it answers, null to never answer.
 * @returns The server.
 */
async function startServer (pid: number | null): Promise<FakeServer> {
  const answer = { pid, startedAt: STARTED_AT, status: 200, uiUrl: '', localUrl: '' }
  const server = http.createServer((request, response) => {
    if (answer.pid === null) {
      return
    }
    if (request.url === '/app-icon') {
      response.writeHead(200, { 'content-type': 'image/svg+xml' })
      response.end('<svg xmlns="http://www.w3.org/2000/svg"/>')
      return
    }
    response.writeHead(answer.status, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ format: 1, pid: answer.pid, name: 'demo', displayName: 'Demo', version: '1.0.0', startedAt: answer.startedAt, uiUrl: answer.uiUrl, localUrl: answer.localUrl }))
  })
  await new Promise<void>(resolve => {
    server.listen(0, '127.0.0.1', resolve)
  })
  const port = (server.address() as AddressInfo).port
  answer.uiUrl = `http://127.0.0.1:${port}`
  answer.localUrl = `http://127.0.0.1:${port}`
  const fake = {
    port,
    answer,
    close: () => new Promise<void>(resolve => {
      server.closeAllConnections()
      server.close(() => resolve())
    })
  }
  servers.push(fake)
  return fake
}

/**
 * Starts a process whose pid instance files can name.
 * @returns The pid.
 */
function livePid (): number {
  const child = spawn('/bin/sleep', ['60'], { stdio: 'ignore' })
  sleepers.push(child)
  return child.pid!
}

/**
 * Writes an instance file, its keys in the order the devtool writes them.
 * @param pid The pid of the file.
 * @param port The port of the server.
 * @param startedAt The start time of the devtool.
 */
function writeInstance (pid: number, port: number, startedAt = STARTED_AT): void {
  writeFileSync(path.join(folder, `${pid}.json`), `${JSON.stringify({ format: 1, pid, name: 'demo', displayName: 'Demo', version: '1.0.0', startedAt, uiUrl: `http://127.0.0.1:${port}`, localUrl: `http://127.0.0.1:${port}`, serverPort: port })}\n`)
}

/**
 * Creates a discovery of the instances folder with short timeouts, recording the ports probed.
 * @param keep Tells whether a failing devtool is kept.
 * @returns The discovery and the ports probed.
 */
function createDiscovery (keep?: () => boolean): { discovery: Discovery, probed: number[] } {
  const probed: number[] = []
  const discovery: Discovery = new Discovery({
    sources: [new LocalHostSource(folder, () => {})],
    intervalMs: 60_000,
    probe: port => {
      probed.push(port)
      return probeIdentity(port, 300)
    },
    icon: port => fetchIcon(port, 300),
    keep
  })
  return { discovery, probed }
}

beforeEach(() => {
  folders = tempFolders()
  folder = path.join(folders.state, 'instances')
  mkdirSync(folder)
})

afterEach(async () => {
  await Promise.all(servers.splice(0).map(server => server.close()))
  for (const child of sleepers.splice(0)) {
    child.kill()
  }
  folders.dispose()
})

describe.runIf(POSIX)('Discovery', () => {
  it('finds a devtool whose server answers the pid of its file, with its icon', async () => {
    const pid = livePid()
    const server = await startServer(pid)
    writeInstance(pid, server.port)
    const { discovery } = createDiscovery()
    await discovery.run(true)
    const [devtool] = discovery.list()
    expect(devtool?.key).toBe(`local|demo|${server.port}`)
    expect(devtool?.reachable).toBe(true)
    expect(devtool?.icon).toMatch(/^data:image\/svg\+xml;base64,/)
    expect(devtool?.group).toBe((await readGroups([pid])).get(pid))
    expect(devtool?.group).toBeGreaterThan(1)
  })

  it('opens the interface addresses the server answers, not those of its file, following their changes', async () => {
    const pid = livePid()
    const server = await startServer(pid)
    writeInstance(pid, server.port)
    server.answer.uiUrl = 'https://devtool.example.dev'
    server.answer.localUrl = 'http://127.0.0.1:5173'
    const { discovery } = createDiscovery()
    const changes: number[] = []
    discovery.on('change', () => changes.push(1))
    await discovery.run(true)
    expect(discovery.list()[0]?.instance).toMatchObject({ uiUrl: 'https://devtool.example.dev', localUrl: 'http://127.0.0.1:5173', serverPort: server.port })
    server.answer.uiUrl = `http://127.0.0.1:${server.port}`
    await discovery.run(true)
    expect(discovery.list()[0]?.instance.uiUrl).toBe(`http://127.0.0.1:${server.port}`)
    expect(discovery.list()[0]?.generation).toBe(0)
    expect(changes).toHaveLength(2)
  })

  it('ignores a server whose answer has no interface address', async () => {
    const pid = livePid()
    const server = await startServer(pid)
    server.answer.localUrl = ''
    writeInstance(pid, server.port)
    const { discovery } = createDiscovery()
    await discovery.run(true)
    expect(discovery.list()).toEqual([])
  })

  it('ignores a file whose pid was reused: the server answers the same pid with another start time', async () => {
    const pid = livePid()
    const server = await startServer(pid)
    server.answer.startedAt = '2026-12-03T10:00:00.000Z'
    writeInstance(pid, server.port)
    const { discovery } = createDiscovery()
    await discovery.run(true)
    expect(discovery.list()).toEqual([])
  })

  it('ignores a devtool whose identity is refused, as when it is not exposed to desktop applications', async () => {
    const pid = livePid()
    const server = await startServer(pid)
    server.answer.status = 404
    writeInstance(pid, server.port)
    const { discovery } = createDiscovery()
    await discovery.run(true)
    expect(discovery.list()).toEqual([])
  })

  it('keeps the process group of a devtool when a read of the groups fails', async () => {
    const pid = livePid()
    const server = await startServer(pid)
    writeInstance(pid, server.port)
    let groupsWork = true
    const source = new LocalHostSource(folder, () => {})
    const discovery = new Discovery({
      sources: [{
        hosts: async () => (await source.hosts()).map(host => ({
          ...host,
          list: async () => (await host.list()).map(listed => ({ ...listed, group: groupsWork ? listed.group : null }))
        })),
        owns: hostId => source.owns(hostId),
        dispose: () => source.dispose()
      }],
      intervalMs: 60_000,
      probe: port => probeIdentity(port, 300),
      icon: () => Promise.resolve(null)
    })
    await discovery.run(true)
    const group = discovery.list()[0]?.group
    expect(group).toBeGreaterThan(1)
    groupsWork = false
    await discovery.run(true)
    expect(discovery.list()[0]?.group).toBe(group)
  })

  it('asks for the icon once per process of a devtool', async () => {
    const pid = livePid()
    const server = await startServer(pid)
    writeInstance(pid, server.port)
    const asked: number[] = []
    const discovery = new Discovery({
      sources: [new LocalHostSource(folder, () => {})],
      intervalMs: 60_000,
      probe: port => probeIdentity(port, 300),
      icon: port => {
        asked.push(port)
        return Promise.resolve(null)
      }
    })
    await discovery.run(true)
    await discovery.run(true)
    await discovery.run(true)
    expect(asked).toEqual([server.port])
  })

  it('ignores a devtool whose server answers another pid', async () => {
    const pid = livePid()
    const server = await startServer(livePid())
    writeInstance(pid, server.port)
    const { discovery, probed } = createDiscovery()
    await discovery.run(true)
    expect(probed).toEqual([server.port])
    expect(discovery.list()).toEqual([])
  })

  it('gives up on a server that does not answer in time', async () => {
    const pid = livePid()
    const server = await startServer(null)
    writeInstance(pid, server.port)
    const { discovery } = createDiscovery()
    const started = Date.now()
    await discovery.run(true)
    expect(Date.now() - started).toBeLessThan(1500)
    expect(discovery.list()).toEqual([])
  })

  it('skips the file of a dead process without asking its port', async () => {
    const server = await startServer(999_999)
    writeInstance(999_999, server.port)
    const { discovery, probed } = createDiscovery()
    await discovery.run(true)
    expect(probed).toEqual([])
    expect(discovery.list()).toEqual([])
  })

  it('drops a devtool after two failed full rounds only, quick rounds counting no failure', async () => {
    const pid = livePid()
    const server = await startServer(pid)
    writeInstance(pid, server.port)
    const { discovery } = createDiscovery()
    await discovery.run(true)
    server.answer.pid = null
    await discovery.run(true)
    expect(discovery.list()).toHaveLength(1)
    expect(discovery.list()[0]?.reachable).toBe(false)
    await discovery.run(false)
    await discovery.run(false)
    expect(discovery.list()).toHaveLength(1)
    await discovery.run(true)
    expect(discovery.list()).toEqual([])
  })

  it('keeps a failing devtool while asked to', async () => {
    const pid = livePid()
    const server = await startServer(pid)
    writeInstance(pid, server.port)
    let keep = true
    const { discovery } = createDiscovery(() => keep)
    await discovery.run(true)
    rmSync(path.join(folder, `${pid}.json`))
    await discovery.run(true)
    await discovery.run(true)
    await discovery.run(true)
    expect(discovery.list()).toHaveLength(1)
    keep = false
    await discovery.run(true)
    expect(discovery.list()).toEqual([])
  })

  it('keeps the same devtool when it restarts with a new pid on the same port', async () => {
    const first = livePid()
    const server = await startServer(first)
    writeInstance(first, server.port)
    const { discovery } = createDiscovery()
    await discovery.run(true)
    const before = discovery.list()[0]
    rmSync(path.join(folder, `${first}.json`))
    const second = livePid()
    server.answer.pid = second
    server.answer.startedAt = '2026-12-03T09:05:00.000Z'
    writeInstance(second, server.port, server.answer.startedAt)
    await discovery.run(true)
    const after = discovery.list()[0]
    expect(after).toBe(before)
    expect(after?.instance.pid).toBe(second)
    expect(after?.generation).toBe(1)
  })

  it('folds the rounds asked while one runs into one more', async () => {
    const pid = livePid()
    const server = await startServer(pid)
    writeInstance(pid, server.port)
    const { discovery, probed } = createDiscovery()
    await Promise.all([discovery.run(true), discovery.run(false), discovery.run(true), discovery.run(false)])
    expect(probed).toHaveLength(2)
  })

  it('tells about changes', async () => {
    const pid = livePid()
    const server = await startServer(pid)
    const { discovery } = createDiscovery()
    let changes = 0
    discovery.on('change', () => changes++)
    await discovery.run(true)
    expect(changes).toBe(0)
    writeInstance(pid, server.port)
    await discovery.run(true)
    expect(changes).toBe(1)
    await discovery.run(true)
    expect(changes).toBe(1)
  })
})
