import { type ChildProcess, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { DISTRO } from './launchers/config'
import { wslShellArgs } from './launchers/scripts'
import { type RunResult, runProcess } from './process'

/** Longest wait for `wsl.exe` to list the running distributions. */
const LIST_TIMEOUT_MS = 10_000

/**
 * Decodes the output of `wsl.exe` itself, which is UTF-16LE unless `WSL_UTF8` is honored, with or without a BOM.
 * @param output The raw output.
 * @returns The text, without NUL characters.
 */
export function decodeWslOutput (output: Buffer): string {
  let text: string
  if (output.length >= 2 && output[0] === 0xff && output[1] === 0xfe) {
    text = output.subarray(2).toString('utf16le')
  } else if (output.length >= 3 && output[0] === 0xef && output[1] === 0xbb && output[2] === 0xbf) {
    text = output.subarray(3).toString('utf8')
  } else if (looksUtf16le(output)) {
    text = output.toString('utf16le')
  } else {
    text = output.toString('utf8')
  }
  return text.replaceAll('\0', '')
}

/**
 * Tells whether a buffer holds UTF-16LE text: mostly NUL bytes at odd offsets, as ASCII text encoded that way has.
 * @param output The raw output.
 * @returns True when at least half of the odd bytes are NUL.
 */
function looksUtf16le (output: Buffer): boolean {
  let pairs = 0
  let nulls = 0
  for (let index = 1; index < output.length; index += 2) {
    pairs++
    if (output[index] === 0) {
      nulls++
    }
  }
  return pairs > 0 && nulls * 2 >= pairs
}

/**
 * Reads the names of distributions printed by `wsl.exe -l -q`, dropping anything that is not a name.
 * @param output The raw output.
 * @returns The names, in order.
 */
export function parseDistroList (output: Buffer): string[] {
  return decodeWslOutput(output)
    .split(/\r?\n|\r/)
    .map(line => line.trim())
    .filter(line => DISTRO.test(line))
}

/**
 * Gives the path of `wsl.exe`: the one of the Windows folder when it exists, else the one found on the PATH.
 * @param env The environment.
 * @returns The program.
 */
export function defaultWslExecutable (env: NodeJS.ProcessEnv = process.env): string {
  const root = env.SystemRoot ?? env.windir
  const candidate = root ? path.win32.join(root, 'System32', 'wsl.exe') : null
  return candidate && existsSync(candidate) ? candidate : 'wsl.exe'
}

/** Runs scripts in WSL distributions through `wsl.exe`. */
export class WslClient {
  private readonly _executable: string

  private readonly _env: NodeJS.ProcessEnv

  /**
   * Uses a `wsl.exe`.
   * @param executable The program.
   * @param env The environment given to it.
   */
  constructor (executable: string = defaultWslExecutable(), env: NodeJS.ProcessEnv = process.env) {
    this._executable = executable
    this._env = { ...env, WSL_UTF8: '1' }
  }

  /**
   * Lists the running distributions, never starting one. With `-q`, `wsl.exe` prints nothing and exits with 0 when
   * none runs, so any other exit is a failure.
   * @returns The names, null when `wsl.exe` failed.
   */
  async runningDistros (): Promise<string[] | null> {
    const result = await runProcess(this._executable, ['-l', '--running', '-q'], { timeoutMs: LIST_TIMEOUT_MS, env: this._env, maxBytes: 64 * 1024 })
    return !result.error && result.code === 0 ? parseDistroList(result.stdout) : null
  }

  /**
   * Runs a script with `sh` in a distribution, waiting for it.
   * @param distro The distribution, which starts if it is not running.
   * @param script The POSIX shell script.
   * @param timeoutMs Longest run.
   * @returns The outcome.
   */
  run (distro: string, script: string, timeoutMs: number): Promise<RunResult> {
    return runProcess(this._executable, wslShellArgs(distro, script), { timeoutMs, env: this._env })
  }

  /**
   * Starts a script with `sh` in a distribution, left running on its own after the application exits.
   * @param distro The distribution, which starts if it is not running.
   * @param script The POSIX shell script.
   * @returns The `wsl.exe` process, once started; rejects when it could not start.
   */
  spawnDetached (distro: string, script: string): Promise<ChildProcess> {
    return new Promise<ChildProcess>((resolve, reject) => {
      const child = spawn(this._executable, wslShellArgs(distro, script), { env: this._env, detached: true, windowsHide: true, stdio: 'ignore' })
      child.once('spawn', () => {
        child.removeAllListeners('error')
        child.on('error', () => {})
        child.unref()
        resolve(child)
      })
      child.once('error', reject)
    })
  }

  /**
   * Starts a script with `sh` in a distribution whose input is written and output read.
   * @param distro The distribution, which starts if it is not running.
   * @param script The POSIX shell script.
   * @returns The `wsl.exe` process.
   */
  spawnPiped (distro: string, script: string): ChildProcess {
    return spawn(this._executable, wslShellArgs(distro, script), { env: this._env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
  }
}
