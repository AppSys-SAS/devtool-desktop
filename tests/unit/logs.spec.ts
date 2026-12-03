import { spawn } from 'node:child_process'
import { appendFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { followFile, followProcess, lastLines } from '../../src/main/launchers/logs'
import { POSIX, type TempFolders, tempFolders, waitUntil } from './helpers'

describe('lastLines', () => {
  it('keeps the last lines, a final line break not counting', () => {
    expect(lastLines('a\nb\nc\n', 2)).toBe('b\nc\n')
    expect(lastLines('a\nb\nc', 2)).toBe('b\nc')
    expect(lastLines('a\nb\n', 5)).toBe('a\nb\n')
    expect(lastLines('', 3)).toBe('')
  })
})

describe('followFile', () => {
  let folders: TempFolders
  let file: string

  beforeEach(() => {
    folders = tempFolders()
    file = path.join(folders.state, 'demo.log')
  })

  afterEach(() => folders.dispose())

  it('sends the last 200 lines, then what is appended, then starts over when the file is truncated', async () => {
    writeFileSync(file, Array.from({ length: 300 }, (_, index) => `line ${index}\n`).join(''))
    const chunks: { text: string, reset: boolean }[] = []
    const follower = followFile(file, 200, (text, reset) => chunks.push({ text, reset }), 20)
    try {
      await waitUntil(() => chunks.length === 1)
      expect(chunks[0]?.reset).toBe(true)
      expect(chunks[0]?.text.split('\n').filter(Boolean)).toHaveLength(200)
      expect(chunks[0]?.text.startsWith('line 100\n')).toBe(true)

      appendFileSync(file, 'more é')
      await waitUntil(() => chunks.length === 2)
      expect(chunks[1]).toEqual({ text: 'more é', reset: false })

      writeFileSync(file, 'new run\n')
      await waitUntil(() => chunks.some(chunk => chunk.text === 'new run\n'))
      expect(chunks.slice(2)).toEqual([{ text: '', reset: true }, { text: 'new run\n', reset: false }])
    } finally {
      follower.close()
    }
  })

  it('waits for a log that does not exist yet', async () => {
    const chunks: string[] = []
    const follower = followFile(file, 200, text => chunks.push(text), 20)
    try {
      await new Promise(resolve => {
        setTimeout(resolve, 100)
      })
      expect(chunks).toEqual([])
      writeFileSync(file, 'started\n')
      await waitUntil(() => chunks.includes('started\n'))
    } finally {
      follower.close()
    }
  })
})

describe.runIf(POSIX)('followProcess', () => {
  it('closes the input of the process, which ends by itself', async () => {
    const child = spawn('/bin/sh', ['-c', 'echo ready; cat >/dev/null'], { stdio: ['pipe', 'pipe', 'pipe'] })
    const chunks: string[] = []
    const follower = followProcess(child, text => chunks.push(text), 60_000)
    await waitUntil(() => chunks.includes('ready\n'))
    follower.close()
    await waitUntil(() => child.exitCode === 0)
  })

  it('kills a process that outlives its closed input', async () => {
    const child = spawn('/bin/sleep', ['30'], { stdio: ['pipe', 'pipe', 'pipe'] })
    const follower = followProcess(child, () => {}, 100)
    follower.close()
    await waitUntil(() => child.signalCode === 'SIGTERM')
  })
})
