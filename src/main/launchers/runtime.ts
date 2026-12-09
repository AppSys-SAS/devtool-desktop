import { spawn } from 'node:child_process'
import { accessSync, constants } from 'node:fs'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { dataFolder as appDataFolder } from '../paths'
import { type RunResult, hostEnvironment, runProcess } from '../process'
import type { WslClient } from '../wsl'
import type { LauncherConfig } from './config'
import { type LogFollower, type LogListener, followFile, followProcess } from './logs'
import { DATA_VARIABLE, LAUNCH_VARIABLE, PID_FILE_VARIABLE, launchScript, sessionScript, statusScript, stopScript, wslLogsScript, wslStartScript } from './scripts'

/** Wait after SIGINT before a launcher's process group gets SIGKILL. */
export const STOP_GRACE_MS = 10_000

/** Interval between checks of a stopping process group. */
export const STOP_POLL_MS = 500

/** Number of lines of a log shown before following it. */
export const LOG_LINES = 200

/** Longest wait for the state of the launchers. */
const STATUS_TIMEOUT_MS = 10_000

/** Login shells known to run `-l -c 'exec /bin/sh -c "$VARIABLE"'`; any other one is replaced by `/bin/sh`. */
const SUPPORTED_SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'mksh', 'ash', 'fish'])

/** Longest wait, after a start, for the command to record its process group. */
const START_WAIT_MS = 20_000

/** Interval between reads of the state of a starting launcher. */
const START_POLL_MS = 250

/** Tolerance when comparing a time recorded by a launched command with the start, recorded in whole seconds. */
const START_CLOCK_SKEW_MS = 2000

/** The process group of a launcher. */
export interface GroupState {
  running: boolean
  /** When the group started, epoch milliseconds, null when stopped or unknown. */
  startedAt: number | null
  /** The process group, null when stopped. */
  group: number | null
  /** When a recorded group that no longer runs had started, epoch milliseconds, null when none is recorded. */
  exitedAt: number | null
}

/** Outcome of stopping a launcher. */
export type StopOutcome = 'stopped' | 'killed' | 'not-running'

/** Where launchers run: this machine or a WSL distribution. */
export interface LauncherRuntime {
  /**
   * Tells the state of the process groups of launchers.
   * @param slugs The launchers.
   * @returns The state of each launcher, null when it could not be read.
   */
  status: (slugs: readonly string[]) => Promise<Map<string, GroupState> | null>
  /** The data folder of the application on the machine, null when scripts resolve it themselves. */
  readonly dataFolder: string | null
  /**
   * Starts a launcher, which records its process group before its login shell starts, unless the group it recorded
   * before still runs.
   * @param launcher The launcher.
   * @param nodeRelease For a devtool launcher on a line of Node.js managed by the application, its newest release, null
   * when unknown.
   * @returns Resolves once the command is started.
   */
  start: (launcher: LauncherConfig, nodeRelease?: string | null) => Promise<void>
  /**
   * Stops a launcher: SIGINT to its process group, SIGKILL after the grace period.
   * @param slug The launcher.
   * @returns What happened.
   */
  stop: (slug: string) => Promise<StopOutcome>
  /**
   * Follows the log of a launcher.
   * @param slug The launcher.
   * @param listener Receives the output.
   * @returns The follower.
   */
  followLogs: (slug: string, listener: LogListener) => LogFollower
  /**
   * Runs a POSIX shell script on the machine.
   * @param script The script.
   * @param timeoutMs Longest run.
   * @returns Its exit code and output.
   * @throws When the machine cannot run it now, such as a WSL distribution that does not run.
   */
  runScript: (script: string, timeoutMs: number) => Promise<RunResult>
}

/** Timing of a runtime, shorter in tests. */
export interface RuntimeTiming {
  graceMs: number
  pollMs: number
}

const DEFAULT_TIMING: RuntimeTiming = { graceMs: STOP_GRACE_MS, pollMs: STOP_POLL_MS }

/**
 * Reads a start time printed by a status script.
 * @param text The epoch seconds.
 * @returns The epoch milliseconds, null when not a positive number.
 */
function parseStart (text: string | undefined): number | null {
  const seconds = Number(text)
  return text && Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : null
}

/**
 * Reads the output of a status script, its times brought to the clock of the application.
 * @param output The output: `@now <epoch seconds>`, then per launcher `<slug> running <epoch seconds> <group>`,
 * `<slug> exited <epoch seconds>` for a recorded group that no longer runs, or `<slug> stopped`.
 * @param slugs The launchers asked for, the others being ignored.
 * @param now The clock of the application, epoch milliseconds.
 * @returns The state of each launcher asked for, stopped when missing from the output.
 */
export function parseStatus (output: string, slugs: readonly string[], now: number = Date.now()): Map<string, GroupState> {
  const states = new Map<string, GroupState>(slugs.map(slug => [slug, { running: false, startedAt: null, group: null, exitedAt: null }]))
  const lines = output.split('\n').map(line => line.trim().split(' '))
  const hostNow = parseStart(lines.find(([word]) => word === '@now')?.[1])
  const offset = hostNow === null ? 0 : now - hostNow
  /**
   * Brings a time of the host to the clock of the application.
   * @param text The epoch seconds printed by the host.
   * @returns The epoch milliseconds, null when not a time.
   */
  const time = (text: string | undefined): number | null => {
    const value = parseStart(text)
    return value === null ? null : value + offset
  }
  for (const [slug, state, start, group] of lines) {
    if (!slug || !states.has(slug)) {
      continue
    }
    if (state === 'running') {
      const pgid = Number(group)
      states.set(slug, { running: true, startedAt: time(start), group: Number.isSafeInteger(pgid) && pgid > 1 ? pgid : null, exitedAt: null })
    } else if (state === 'exited') {
      states.set(slug, { running: false, startedAt: null, group: null, exitedAt: time(start) })
    }
  }
  return states
}

/**
 * Reads the outcome printed by a stop script.
 * @param output The output.
 * @returns The outcome.
 * @throws When the group outlived SIGKILL, or the script printed no outcome.
 */
function parseStopOutcome (output: string): StopOutcome {
  const outcome = output.trim().split('\n').pop()
  if (outcome === 'stopped' || outcome === 'killed' || outcome === 'not-running') {
    return outcome
  }
  throw new Error(outcome === 'failed' ? 'the process group still runs after SIGKILL' : 'the stop did not complete')
}

/**
 * Tells whether a file is an executable program.
 * @param file The file.
 * @returns True when it can be run.
 */
function isExecutable (file: string): boolean {
  try {
    accessSync(file, constants.X_OK)
    return true
  } catch {
    return false
  }
}

/**
 * Gives the login shell of the user: `$SHELL`, else the shell of the user account, else `/bin/sh`. A shell that may not
 * run a command as a login shell the POSIX way, such as csh or nushell, is replaced by `/bin/sh`.
 * @param env The environment.
 * @param accountShell The shell of the user account.
 * @returns The shell program.
 */
export function loginShell (env: NodeJS.ProcessEnv, accountShell: string | null): string {
  for (const candidate of [env.SHELL, accountShell]) {
    if (candidate && path.isAbsolute(candidate) && isExecutable(candidate)) {
      return SUPPORTED_SHELLS.has(path.basename(candidate)) ? candidate : '/bin/sh'
    }
  }
  return '/bin/sh'
}

/**
 * Gives the shell of the user account.
 * @returns The shell, null when the account has none.
 */
function accountShell (): string | null {
  try {
    return os.userInfo().shell
  } catch {
    return null
  }
}

/**
 * Waits until a starting launcher records its process group, so that an action following the start finds it.
 * @param runtime The runtime of the launcher.
 * @param slug The launcher.
 * @param ended Tells whether the process started has already ended.
 * @returns Resolves once the group is recorded, also when it ended since, or the wait is over.
 * @throws When the process ended without recording a group for this start.
 */
async function waitForGroup (runtime: LauncherRuntime, slug: string, ended: () => boolean): Promise<void> {
  const startedAt = Date.now()
  const end = startedAt + START_WAIT_MS
  while (Date.now() < end) {
    const hasEnded = ended()
    const state = (await runtime.status([slug]))?.get(slug)
    const exitedSinceStart = state?.exitedAt !== null && state?.exitedAt !== undefined && state.exitedAt >= startedAt - START_CLOCK_SKEW_MS
    if (state?.running || (hasEnded && exitedSinceStart)) {
      return
    }
    if (hasEnded) {
      throw new Error('The command ended before recording its process group: see its logs.')
    }
    await new Promise(resolve => {
      setTimeout(resolve, START_POLL_MS)
    })
  }
}

/**
 * Gives the environment a launched command starts from: that of a terminal without the variables of Electron and
 * Chromium.
 * @param env The environment of a terminal.
 * @returns The environment.
 */
function commandEnvironment (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([key]) => !/^(ELECTRON_|CHROME_)/.test(key)))
}

/** Runs launchers on this machine, macOS or Linux, each in its own process group. */
export class LocalRuntime implements LauncherRuntime {
  private readonly _stateFolder: string

  private readonly _env: NodeJS.ProcessEnv

  private readonly _home: string

  private readonly _timing: RuntimeTiming

  readonly dataFolder: string

  /**
   * Runs launchers with their files in a folder, every command in the environment of a terminal.
   * @param stateFolder The folder of the logs and pid files.
   * @param env The environment of the application.
   * @param home The home folder, where login shells start.
   * @param timing The grace period and poll interval of stops.
   * @param dataFolder The data folder of the application, holding the versions it installs.
   */
  constructor (stateFolder: string, env: NodeJS.ProcessEnv = process.env, home: string = os.homedir(), timing: RuntimeTiming = DEFAULT_TIMING, dataFolder: string = appDataFolder(env, home)) {
    this._stateFolder = stateFolder
    this._env = hostEnvironment(env)
    this._home = home
    this._timing = timing
    this.dataFolder = dataFolder
  }

  /**
   * Tells the state of the process groups of launchers.
   * @param slugs The launchers.
   * @returns The state of each launcher, null when it could not be read.
   */
  async status (slugs: readonly string[]): Promise<Map<string, GroupState> | null> {
    const result = await runProcess('/bin/sh', ['-c', statusScript(slugs, this._stateFolder)], { timeoutMs: STATUS_TIMEOUT_MS, env: this._env })
    return result.code === 0 ? parseStatus(result.stdout.toString('utf8'), slugs) : null
  }

  /**
   * Starts a launcher through the login shell of the user, in a new session and process group, its output going to
   * its log, emptied first.
   * @param launcher The launcher.
   * @param nodeRelease For a devtool launcher on a line of Node.js managed by the application, its newest release, null
   * when unknown.
   * @returns Resolves once the command recorded its process group, ended, or took too long to.
   */
  async start (launcher: LauncherConfig, nodeRelease: string | null = null): Promise<void> {
    await fs.mkdir(this._stateFolder, { recursive: true, mode: 0o700 })
    const states = await this.status([launcher.slug])
    if (!states) {
      throw new Error('the state of the launcher could not be read')
    }
    if (states.get(launcher.slug)?.running) {
      return
    }
    const log = await fs.open(path.join(this._stateFolder, `${launcher.slug}.log`), 'w', 0o600)
    let ended = false
    try {
      const env = {
        ...commandEnvironment(this._env),
        [LAUNCH_VARIABLE]: launchScript(launcher, nodeRelease),
        [PID_FILE_VARIABLE]: path.join(this._stateFolder, `${launcher.slug}.pid`),
        [DATA_VARIABLE]: this.dataFolder
      }
      await new Promise<void>((resolve, reject) => {
        const child = spawn('/bin/sh', ['-c', sessionScript(), 'sh', loginShell(this._env, accountShell())], {
          cwd: this._home,
          env,
          detached: true,
          stdio: ['ignore', log.fd, log.fd]
        })
        child.once('spawn', () => {
          child.removeAllListeners('error')
          child.on('error', () => {})
          child.once('exit', () => {
            ended = true
          })
          child.unref()
          resolve()
        })
        child.once('error', reject)
      })
    } finally {
      await log.close()
    }
    await waitForGroup(this, launcher.slug, () => ended)
  }

  /**
   * Stops a launcher: SIGINT to its process group, SIGKILL after the grace period.
   * @param slug The launcher.
   * @returns What happened.
   */
  async stop (slug: string): Promise<StopOutcome> {
    const { graceMs, pollMs } = this._timing
    const result = await runProcess('/bin/sh', ['-c', stopScript(slug, this._stateFolder, graceMs, pollMs)], { timeoutMs: graceMs + 15_000, env: this._env })
    return parseStopOutcome(result.stdout.toString('utf8'))
  }

  /**
   * Follows the log file of a launcher.
   * @param slug The launcher.
   * @param listener Receives the output.
   * @returns The follower.
   */
  followLogs (slug: string, listener: LogListener): LogFollower {
    return followFile(path.join(this._stateFolder, `${slug}.log`), LOG_LINES, listener)
  }

  /**
   * Runs a POSIX shell script on this machine, in the environment of a terminal.
   * @param script The script.
   * @param timeoutMs Longest run.
   * @returns Its exit code and output.
   */
  runScript (script: string, timeoutMs: number): Promise<RunResult> {
    return runProcess('/bin/sh', ['-c', script], { timeoutMs, env: this._env })
  }
}

/** Runs launchers inside a WSL distribution, each through a `wsl.exe` living as long as its command. */
export class WslRuntime implements LauncherRuntime {
  private readonly _distro: string

  private readonly _client: WslClient

  private readonly _timing: RuntimeTiming

  readonly dataFolder = null

  /**
   * Runs launchers in a distribution.
   * @param distro The distribution, its name in any case.
   * @param client Runs `wsl.exe`.
   * @param timing The grace period and poll interval of stops.
   */
  constructor (distro: string, client: WslClient, timing: RuntimeTiming = DEFAULT_TIMING) {
    this._distro = distro
    this._client = client
    this._timing = timing
  }

  /**
   * Tells the state of the process groups of launchers, all stopped when the distribution does not run.
   * @param slugs The launchers.
   * @returns The state of each launcher, null when it could not be read.
   */
  async status (slugs: readonly string[]): Promise<Map<string, GroupState> | null> {
    const running = await this.isRunning()
    if (running === null) {
      return null
    }
    if (!running) {
      return parseStatus('', slugs)
    }
    const result = await this._client.run(this._distro, statusScript(slugs, null), STATUS_TIMEOUT_MS)
    return result.code === 0 ? parseStatus(result.stdout.toString('utf8'), slugs) : null
  }

  /**
   * Starts a launcher in the distribution, starting the distribution when needed.
   * @param launcher The launcher.
   * @param nodeRelease For a devtool launcher on a line of Node.js managed by the application, its newest release, null
   * when unknown.
   * @returns Resolves once the command recorded its process group, ended, or took too long to.
   * @throws When `wsl.exe` ended before the command recorded its process group.
   */
  async start (launcher: LauncherConfig, nodeRelease: string | null = null): Promise<void> {
    const child = await this._client.spawnDetached(this._distro, wslStartScript(launcher, nodeRelease))
    let ended = false
    child.once('exit', () => {
      ended = true
    })
    await waitForGroup(this, launcher.slug, () => ended).catch((error: unknown) => {
      throw new Error(`${error instanceof Error ? error.message : String(error)} If the log is empty, check that the WSL distribution ${this._distro} exists and starts: wsl.exe -d ${this._distro}`)
    })
  }

  /**
   * Stops a launcher: SIGINT to its process group, SIGKILL after the grace period.
   * @param slug The launcher.
   * @returns What happened, not running when the distribution does not run.
   * @throws When the running distributions could not be listed.
   */
  async stop (slug: string): Promise<StopOutcome> {
    const running = await this.isRunning()
    if (running === null) {
      throw new Error('the running WSL distributions could not be listed')
    }
    if (!running) {
      return 'not-running'
    }
    const { graceMs, pollMs } = this._timing
    const result = await this._client.run(this._distro, stopScript(slug, null, graceMs, pollMs), graceMs + 20_000)
    return parseStopOutcome(result.stdout.toString('utf8'))
  }

  /**
   * Follows the log of a launcher with `tail` in the distribution, nothing when the distribution does not run.
   * @param slug The launcher.
   * @param listener Receives the output.
   * @returns The follower.
   */
  followLogs (slug: string, listener: LogListener): LogFollower {
    let closed = false
    let follower: LogFollower | null = null
    void this.isRunning().then(running => {
      if (closed) {
        return
      }
      if (!running) {
        listener(running === null ? 'The running WSL distributions could not be listed.\n' : `The WSL distribution ${this._distro} is not running.\n`, true)
        return
      }
      try {
        follower = followProcess(this._client.spawnPiped(this._distro, wslLogsScript(slug, LOG_LINES)), listener)
      } catch (error) {
        listener(`The log could not be read: ${error instanceof Error ? error.message : String(error)}\n`, true)
      }
    })
    return {
      /**
       * Stops following the log, before or after `tail` started.
       */
      close: () => {
        closed = true
        follower?.close()
      }
    }
  }

  /**
   * Runs a POSIX shell script in the distribution, after checking that it runs, so that reading a distribution seen
   * stopped does not start it; one stopping right after the check is started again.
   * @param script The script.
   * @param timeoutMs Longest run.
   * @returns Its exit code and output.
   * @throws When the distribution does not run, or the running distributions could not be listed.
   */
  async runScript (script: string, timeoutMs: number): Promise<RunResult> {
    const running = await this.isRunning()
    if (running === null) {
      throw new Error('the running WSL distributions could not be listed')
    }
    if (!running) {
      throw new Error(`the WSL distribution ${this._distro} is not running`)
    }
    return this._client.run(this._distro, script, timeoutMs)
  }

  /**
   * Tells whether the distribution runs, asking `wsl.exe` right before a call that would start it otherwise.
   * @returns True when it is listed as running, false when it is not, null when the listing failed.
   */
  private async isRunning (): Promise<boolean | null> {
    const distros = await this._client.runningDistros()
    return distros ? distros.some(distro => distro.toLowerCase() === this._distro.toLowerCase()) : null
  }
}
