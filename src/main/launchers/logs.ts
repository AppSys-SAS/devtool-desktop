import type { ChildProcess } from 'node:child_process'
import fs from 'node:fs/promises'
import { StringDecoder } from 'node:string_decoder'

/** Receives the output of a log: text to append, after clearing what was shown when `reset` is true. */
export type LogListener = (text: string, reset: boolean) => void

/** A log being followed. */
export interface LogFollower {
  /** Stops following the log. */
  close: () => void
}

/** Largest read of a log at once. */
const MAX_READ_BYTES = 1024 * 1024

/**
 * Keeps the last lines of a text.
 * @param text The text.
 * @param count Number of lines kept.
 * @returns The last `count` lines, a final line break not counting as a line.
 */
export function lastLines (text: string, count: number): string {
  const end = text.endsWith('\n') ? text.length - 1 : text.length
  let start = end
  for (let found = 0; found < count; found++) {
    const index = text.lastIndexOf('\n', start - 1)
    if (index < 0) {
      return text
    }
    start = index
  }
  return text.slice(start + 1)
}

/**
 * Reads a range of a file.
 * @param file The file.
 * @param start The first byte.
 * @param length Number of bytes.
 * @returns The bytes read.
 */
async function readRange (file: string, start: number, length: number): Promise<Buffer> {
  const handle = await fs.open(file, 'r')
  try {
    const buffer = Buffer.alloc(length)
    const { bytesRead } = await handle.read(buffer, 0, length, start)
    return buffer.subarray(0, bytesRead)
  } finally {
    await handle.close()
  }
}

/**
 * Follows a log file: its last lines first, then what is appended, starting over when the file is truncated.
 * @param file The file, which may not exist yet.
 * @param lines Number of lines shown first.
 * @param listener Receives the output.
 * @param intervalMs Interval between checks of the file.
 * @returns The follower.
 */
export function followFile (file: string, lines: number, listener: LogListener, intervalMs = 500): LogFollower {
  let offset = 0
  let first = true
  let busy = false
  let closed = false
  let decoder = new StringDecoder('utf8')

  /**
   * Hands output to the listener unless the follower was closed meanwhile.
   * @param text The text.
   * @param reset Whether to clear what was shown first.
   */
  const send = (text: string, reset: boolean): void => {
    if (!closed && (text || reset)) {
      listener(text, reset)
    }
  }

  /**
   * Reads what changed in the file since the last check.
   * @returns Resolves once the change is sent.
   */
  const check = async (): Promise<void> => {
    const size = await fs.stat(file).then(stat => stat.size, () => null)
    if (closed || size === null) {
      return
    }
    if (first) {
      first = false
      const start = Math.max(0, size - MAX_READ_BYTES)
      const text = decoder.write(await readRange(file, start, size - start))
      offset = size
      send(lastLines(text, lines), true)
      return
    }
    if (size < offset) {
      offset = 0
      decoder = new StringDecoder('utf8')
      send('', true)
    }
    if (size > offset) {
      const chunk = await readRange(file, offset, Math.min(size - offset, MAX_READ_BYTES))
      offset += chunk.length
      send(decoder.write(chunk), false)
    }
  }

  /**
   * Runs one check unless the previous one is still running.
   */
  const tick = (): void => {
    if (busy || closed) {
      return
    }
    busy = true
    check().catch(() => {}).finally(() => {
      busy = false
    })
  }

  tick()
  const timer = setInterval(tick, intervalMs)
  return {
    /**
     * Stops reading the file.
     */
    close: () => {
      closed = true
      clearInterval(timer)
    }
  }
}

/**
 * Follows the output of a `tail -F` process, starting over when it reports the file truncated.
 * @param child The process, its input and output piped; it ends when its input ends.
 * @param listener Receives the output.
 * @param closeMs Wait, once the input of the process is closed, before killing it.
 * @returns The follower, which closes the input of the process when closed, then kills it if it still runs.
 */
export function followProcess (child: ChildProcess, listener: LogListener, closeMs = 5000): LogFollower {
  const decoder = new StringDecoder('utf8')
  let closed = false
  listener('', true)
  child.stdout?.on('data', (chunk: Buffer) => {
    const text = decoder.write(chunk)
    if (text && !closed) {
      listener(text, false)
    }
  })
  child.stderr?.on('data', (chunk: Buffer) => {
    if (!closed && /truncated/i.test(chunk.toString('utf8'))) {
      listener('', true)
    }
  })
  child.on('error', () => {})
  child.stdin?.on('error', () => {})
  return {
    /**
     * Stops the process following the log.
     */
    close: () => {
      if (closed) {
        return
      }
      closed = true
      child.stdin?.end()
      if (child.exitCode !== null || child.signalCode !== null) {
        return
      }
      const timer = setTimeout(() => child.kill(), closeMs)
      timer.unref()
      child.once('exit', () => clearTimeout(timer))
    }
  }
}
