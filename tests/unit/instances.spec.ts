import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { parseListedLine, readInstances } from '../../src/main/hosts'
import { isSameDevtool, parseIdentity, parseInstance } from '../../src/main/instances'
import { POSIX, type TempFolders, tempFolders } from './helpers'

const INSTANCE = { format: 1, pid: 48213, name: 'acme-devtool', displayName: 'Acme Devtool', version: '1.2.0', startedAt: '2026-12-03T09:12:44.031Z', serverPort: 6730, uiUrl: 'https://devtool.example.dev', localUrl: 'http://127.0.0.1:6731' }

describe('parseInstance', () => {
  it('reads the documented format, one line of JSON', () => {
    expect(parseInstance(`${JSON.stringify(INSTANCE)}\n`)).toEqual({ pid: 48213, name: 'acme-devtool', displayName: 'Acme Devtool', version: '1.2.0', serverPort: 6730, uiUrl: 'https://devtool.example.dev', localUrl: 'http://127.0.0.1:6731', startedAt: '2026-12-03T09:12:44.031Z' })
  })

  it('reads the keys in any order', () => {
    const reversed = Object.fromEntries(Object.entries(INSTANCE).reverse())
    expect(parseInstance(JSON.stringify(reversed))).toEqual(parseInstance(JSON.stringify(INSTANCE)))
  })

  it('accepts a Vite interface address', () => {
    expect(parseInstance(JSON.stringify({ ...INSTANCE, uiUrl: 'http://127.0.0.1:6731' }))?.uiUrl).toBe('http://127.0.0.1:6731')
  })

  it.each([
    ['another format', { ...INSTANCE, format: 2 }],
    ['no format', { ...INSTANCE, format: undefined }],
    ['a pid that is not a positive integer', { ...INSTANCE, pid: -4 }],
    ['pid 1, which is never a devtool', { ...INSTANCE, pid: 1 }],
    ['a pid as text', { ...INSTANCE, pid: '48213' }],
    ['an empty name', { ...INSTANCE, name: '' }],
    ['a port out of range', { ...INSTANCE, serverPort: 70000 }],
    ['a fractional port', { ...INSTANCE, serverPort: 67.5 }],
    ['an interface that is not http', { ...INSTANCE, uiUrl: 'file:///etc/passwd' }],
    ['an interface that is not a URL', { ...INSTANCE, uiUrl: 'nope' }],
    ['no local interface address', { ...INSTANCE, localUrl: undefined }],
    ['a local interface address that is not http', { ...INSTANCE, localUrl: 'ftp://127.0.0.1/' }],
    ['no start date', { ...INSTANCE, startedAt: 12 }],
    ['an array', [INSTANCE]]
  ])('ignores %s', (_label, value) => {
    expect(parseInstance(JSON.stringify(value))).toBeNull()
  })

  it('ignores truncated and empty content', () => {
    expect(parseInstance(JSON.stringify(INSTANCE).slice(0, 40))).toBeNull()
    expect(parseInstance('')).toBeNull()
    expect(parseInstance('null')).toBeNull()
  })
})

describe('parseListedLine', () => {
  it('reads the pid, the process group and the content of an instance file', () => {
    const line = `48213 48200 ${JSON.stringify(INSTANCE)}`
    expect(parseListedLine(line)).toEqual({ instance: parseInstance(JSON.stringify(INSTANCE)), group: 48200 })
    expect(parseListedLine(`48213  ${JSON.stringify(INSTANCE)}`)?.group).toBeNull()
  })

  it('ignores a content naming another pid, and malformed lines', () => {
    expect(parseListedLine(`4 48200 ${JSON.stringify(INSTANCE)}`)).toBeNull()
    expect(parseListedLine('')).toBeNull()
    expect(parseListedLine(JSON.stringify(INSTANCE))).toBeNull()
    expect(parseListedLine(`48213 1 ${JSON.stringify(INSTANCE)}`)?.group).toBeNull()
  })
})

describe('parseIdentity', () => {
  const identity = { format: 1, pid: 7, name: 'a', displayName: '', version: '1', startedAt: '2026-12-03T09:12:44.031Z', uiUrl: 'https://devtool.example.dev', localUrl: 'http://127.0.0.1:6731' }

  it('reads the identity and interface addresses answered by a devtool, its display name defaulting to its name', () => {
    expect(parseIdentity(JSON.stringify(identity))).toEqual({ pid: 7, name: 'a', displayName: 'a', version: '1', startedAt: '2026-12-03T09:12:44.031Z', uiUrl: 'https://devtool.example.dev', localUrl: 'http://127.0.0.1:6731' })
  })

  it('refuses another format, a missing start time or address, and anything that is not JSON', () => {
    expect(parseIdentity(JSON.stringify({ ...identity, uiUrl: undefined }))).toBeNull()
    expect(parseIdentity(JSON.stringify({ ...identity, localUrl: 'file:///etc/passwd' }))).toBeNull()
    expect(parseIdentity(JSON.stringify({ ...identity, format: 2 }))).toBeNull()
    expect(parseIdentity(JSON.stringify({ ...identity, startedAt: undefined }))).toBeNull()
    expect(parseIdentity(JSON.stringify({ ...identity, startedAt: '' }))).toBeNull()
    expect(parseIdentity('<html>')).toBeNull()
  })
})

describe('isSameDevtool', () => {
  const instance = parseInstance(JSON.stringify(INSTANCE))!

  it('needs the same pid and the same start time', () => {
    const { serverPort: _port, uiUrl: _url, localUrl: _local, ...identity } = instance
    expect(isSameDevtool(identity, instance)).toBe(true)
    expect(isSameDevtool({ ...identity, startedAt: '2026-12-04T00:00:00.000Z' }, instance)).toBe(false)
    expect(isSameDevtool({ ...identity, pid: 4 }, instance)).toBe(false)
    expect(isSameDevtool(null, instance)).toBe(false)
  })
})

describe.runIf(POSIX)('readInstances', () => {
  let folders: TempFolders
  let folder: string

  beforeEach(() => {
    folders = tempFolders()
    folder = path.join(folders.state, 'instances')
    mkdirSync(folder)
  })

  afterEach(() => folders.dispose())

  it('lists the instances whose process runs, skipping dead, renamed, temporary and malformed files', async () => {
    /**
     * Writes a file of the instances folder.
     * @param name The file name.
     * @param content Its content.
     */
    const write = (name: string, content: string): void => writeFileSync(path.join(folder, name), content)
    write(`${process.pid}.json`, JSON.stringify({ ...INSTANCE, pid: process.pid }))
    write('999999.json', JSON.stringify({ ...INSTANCE, pid: 999999 }))
    write(`${process.pid}.json.tmp`, JSON.stringify({ ...INSTANCE, pid: process.pid, name: 'tmp' }))
    const other = spawn('/bin/sleep', ['10'], { stdio: 'ignore' })
    write(`${other.pid}.json`, JSON.stringify({ ...INSTANCE, pid: process.pid }))
    write('notes.json', JSON.stringify(INSTANCE))
    write(`${process.ppid}.json`, '{"format":1,')
    try {
      const instances = await readInstances(folder)
      expect(instances.map(instance => instance.pid)).toEqual([process.pid])
    } finally {
      other.kill()
    }
  })

  it('checks the pid before reading the file', async () => {
    writeFileSync(path.join(folder, '4242.json'), JSON.stringify({ ...INSTANCE, pid: 4242 }))
    const asked: number[] = []
    expect(await readInstances(folder, pid => {
      asked.push(pid)
      return false
    })).toEqual([])
    expect(asked).toEqual([4242])
  })

  it('gives nothing for a folder that does not exist yet', async () => {
    expect(await readInstances(path.join(folder, 'missing'))).toEqual([])
  })
})
