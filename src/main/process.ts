import { type ChildProcessByStdio, spawn } from 'node:child_process'
import path from 'node:path'
import type { Readable } from 'node:stream'

/** How to run a short command. */
export interface RunOptions {
  /** Longest run before the command is killed. */
  timeoutMs: number
  env?: NodeJS.ProcessEnv
  cwd?: string
  /** Largest output kept on each stream, the rest being dropped. */
  maxBytes?: number
}

/** Outcome of a short command. */
export interface RunResult {
  /** The exit code, null when the command could not start, was killed or timed out. */
  code: number | null
  stdout: Buffer
  stderr: Buffer
  /** Why the command did not complete, when it did not. */
  error: string | null
}

const DEFAULT_MAX_BYTES = 4 * 1024 * 1024

/** Variables the AppImage runtime sets to describe the application. */
const APPIMAGE_VARIABLES = ['APPIMAGE', 'APPDIR', 'ARGV0', 'OWD']

/** Search paths the AppRun of an AppImage puts folders of the image in. */
const APPIMAGE_SEARCH_PATHS = ['PATH', 'LD_LIBRARY_PATH', 'XDG_DATA_DIRS', 'GSETTINGS_SCHEMA_DIR']

/**
 * Gives the environment of a terminal from that of the application: without the variables of the AppImage the
 * application may run from, nor the folders of the image in the search paths, a search path left empty being removed.
 * @param env The environment of the application.
 * @returns The environment.
 */
export function hostEnvironment (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const image = env.APPDIR?.replace(/\/+$/, '')
  const result = { ...env }
  for (const key of APPIMAGE_VARIABLES) {
    delete result[key]
  }
  if (!image || !path.isAbsolute(image)) {
    return result
  }
  for (const key of APPIMAGE_SEARCH_PATHS) {
    const kept = result[key]?.split(':').filter(entry => {
      const folder = entry.replace(/\/+$/, '')
      return folder !== image && !folder.startsWith(`${image}/`)
    })
    if (kept?.some(Boolean)) {
      result[key] = kept.join(':')
    } else {
      delete result[key]
    }
  }
  return result
}

/**
 * Runs a command to completion, never throwing, with stdin closed and a hidden window on Windows.
 * @param file The program.
 * @param args Its arguments.
 * @param options The timeout, environment and folder.
 * @returns The exit code and output.
 */
export function runProcess (file: string, args: readonly string[], options: RunOptions): Promise<RunResult> {
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES
  return new Promise(resolve => {
    const stdout: Buffer[] = []
    const stderr: Buffer[] = []
    const sizes = { stdout: 0, stderr: 0 }
    let settled = false
    let error: string | null = null

    let child: ChildProcessByStdio<null, Readable, Readable>
    try {
      child = spawn(file, args, { env: options.env, cwd: options.cwd, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    } catch (spawnError) {
      resolve({ code: null, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0), error: spawnError instanceof Error ? spawnError.message : String(spawnError) })
      return
    }
    const timer = setTimeout(() => {
      error = `timed out after ${options.timeoutMs} ms`
      child.kill('SIGKILL')
      settle(null)
    }, options.timeoutMs)

    /**
     * Keeps a chunk of output within the size limit of its stream.
     * @param stream The stream.
     * @param chunks The chunks kept for it.
     * @returns The listener of its data.
     */
    const collect = (stream: 'stdout' | 'stderr', chunks: Buffer[]) => (chunk: Buffer) => {
      const room = maxBytes - sizes[stream]
      if (room > 0) {
        chunks.push(chunk.subarray(0, room))
        sizes[stream] += Math.min(room, chunk.length)
      }
    }
    child.stdout.on('data', collect('stdout', stdout))
    child.stderr.on('data', collect('stderr', stderr))

    /**
     * Resolves once with the outcome.
     * @param code The exit code, null when the command did not complete.
     */
    const settle = (code: number | null): void => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      resolve({ code: error ? null : code, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr), error })
    }
    child.on('error', spawnError => {
      error ??= spawnError.message
      settle(null)
    })
    child.on('close', (code, signal) => {
      if (code === null && !error) {
        error = `killed by ${signal ?? 'a signal'}`
      }
      settle(code)
    })
  })
}
