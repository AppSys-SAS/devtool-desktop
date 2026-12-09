import { EventEmitter } from 'node:events'
import fs from 'node:fs/promises'
import type { HostInstalls, InstallKind, LauncherDraft, LauncherState, LauncherStatus, SaveResult } from '../../shared/api'
import { hostLabel } from '../hosts'
import type { WslClient } from '../wsl'
import { DISTRO, type LauncherConfig, type LoadedConfig, loadConfig, nodeChoice } from './config'
import { saveLaunchers } from './config-file'
import { type NodePrograms, isInstallVersion, listInstalls, listNodePrograms, removeInstall } from './installs'
import { majorOf } from '../../shared/devtool'
import type { LogFollower, LogListener } from './logs'
import { type GroupState, type LauncherRuntime, LocalRuntime, type RuntimeTiming, STOP_GRACE_MS, STOP_POLL_MS, WslRuntime } from './runtime'
/** Interval between reads of the state of the launchers and of the configuration file. */
export const LAUNCHER_INTERVAL_MS = 5000

/** How long a started launcher shows as starting while its process group is not recorded yet. */
const START_WINDOW_MS = 30_000

/** Tolerance between the clock of a host and the application, when comparing start times. */
const CLOCK_SKEW_MS = 2000

/** Message of a launcher whose state could not be read. */
const UNREADABLE_MESSAGE = 'Its state could not be read: it is shown as last read.'

/** Message of a launcher that runs with a definition no longer in the configuration. */
const KEPT_MESSAGE = 'Its configuration was removed or changed where it runs: it stays here until stopped.'

/** A devtool that a launcher may have started. */
export interface MatchCandidate {
  key: string
  host: string
  /** The process group of the devtool's process, null when unknown. */
  group: number | null
}

/** A launcher as matching needs it. */
export interface MatchLauncher {
  slug: string
  host: string
  /** Its process group, null when it has none. */
  group: number | null
}

/**
 * Finds the devtools started by launchers: those whose process belongs to the process group of a launcher on the
 * same host.
 * @param launchers The launchers.
 * @param candidates The devtools.
 * @returns The launcher of each devtool started by one, by devtool key.
 */
export function matchLaunchers (launchers: readonly MatchLauncher[], candidates: readonly MatchCandidate[]): Map<string, string> {
  const matches = new Map<string, string>()
  for (const candidate of candidates) {
    const launcher = launchers.find(item => item.group !== null && item.group === candidate.group && item.host.toLowerCase() === candidate.host.toLowerCase())
    if (launcher) {
      matches.set(candidate.key, launcher.slug)
    }
  }
  return matches
}

/**
 * Keeps the launcher of a devtool it started while the launcher still holds it and runs no other devtool known yet,
 * as during a restart that gives the launcher a new process group before its new devtool answers.
 * @param previous The launcher of each devtool at the previous match.
 * @param current The launcher of each devtool now.
 * @param isHeld Tells whether a launcher runs or is being started or stopped.
 * @param canCarry Tells whether a devtool may keep its launcher: one still tracked that no longer answers, or that is
 * still the process matched before.
 * @returns The current matches, with the kept ones added.
 */
export function carryMatches (previous: ReadonlyMap<string, string>, current: ReadonlyMap<string, string>, isHeld: (slug: string) => boolean, canCarry: (key: string) => boolean): Map<string, string> {
  const matches = new Map(current)
  const matched = new Set(current.values())
  for (const [key, slug] of previous) {
    if (!matches.has(key) && isHeld(slug) && !matched.has(slug) && canCarry(key)) {
      matches.set(key, slug)
    }
  }
  return matches
}

/** Options of the launcher service. */
export interface LauncherServiceOptions {
  configFile: string
  stateFolder: string
  platform: NodeJS.Platform
  env?: NodeJS.ProcessEnv
  home?: string
  /** Runs `wsl.exe`, on Windows. */
  wsl: WslClient | null
  timing?: RuntimeTiming
  intervalMs?: number
  /** Data folder of the application on this machine, holding the versions it installs. */
  dataFolder?: string
  /** Gives the newest release of a line of Node.js, null when unknown. */
  nodeRelease?: (major: number) => Promise<string | null>
}

/** What is known of a launcher between two reads. */
interface RunState {
  group: GroupState
  /** The process group seen running before the current action, so that its devtool stays attached meanwhile. */
  lastGroup: number | null
  busy: 'starting' | 'stopping' | null
  /** Counts the actions begun and ended, so that a read overlapping an action is dropped. */
  actions: number
  /** The last failure of an action or of the command, until the command is seen running again. */
  failure: string | null
  /** Whether the last read of its state failed, the state shown being the one read before. */
  unreadable: boolean
  /** When the last start was asked, epoch milliseconds, until its process group is seen. */
  startAskedAt: number | null
}

/** The launchers of the configuration: their state, and starting, stopping and following them. */
export class LauncherService extends EventEmitter<{ change: [], started: [slug: string] }> {
  private readonly _options: LauncherServiceOptions

  private readonly _local: LocalRuntime

  private readonly _wsl = new Map<string, WslRuntime>()

  private readonly _states = new Map<string, RunState>()

  private readonly _locks = new Map<string, Promise<unknown>>()

  private _saving: Promise<unknown> = Promise.resolve()

  private _config: LoadedConfig

  /** The configuration file as last read, its launchers being the last valid ones while its YAML does not parse. */
  private _loaded: LoadedConfig

  private _configStamp = ''

  private _timer: NodeJS.Timeout | null = null

  private _refreshing: Promise<void> | null = null

  private _refreshAgain = false

  /** Launchers that run with a definition no longer in the configuration, kept until they stop. */
  private _kept = new Set<string>()

  /**
   * Prepares the launchers of a configuration file.
   * @param options The files, platform and timing.
   */
  constructor (options: LauncherServiceOptions) {
    super()
    this._options = options
    this._local = new LocalRuntime(options.stateFolder, options.env, options.home, options.timing, options.dataFolder)
    this._config = { file: options.configFile, text: '', editable: true, launchers: [], problems: [] }
    this._loaded = this._config
  }

  /**
   * Gives the configuration file.
   * @returns The configuration, as last read.
   */
  get config (): LoadedConfig {
    return this._config
  }

  /**
   * Reads the configuration and the state of the launchers now, then every interval.
   */
  start (): void {
    void this.refresh()
    this._timer = setInterval(() => void this.refresh(), this._options.intervalMs ?? LAUNCHER_INTERVAL_MS)
  }

  /**
   * Stops reading states; running launchers keep running.
   */
  dispose (): void {
    if (this._timer) {
      clearInterval(this._timer)
      this._timer = null
    }
  }

  /**
   * Reads the configuration file when it changed, then the state of every launcher. Calls made while a read runs
   * are folded into one more read after it.
   * @returns Resolves once read, never rejecting.
   */
  refresh (): Promise<void> {
    if (this._refreshing) {
      this._refreshAgain = true
      return this._refreshing
    }
    this._refreshing = (async () => {
      do {
        this._refreshAgain = false
        await this.readConfig().catch(() => {})
        this.applyConfig()
        await this.readStates().catch(() => {})
        this.applyConfig()
      } while (this._refreshAgain)
    })().finally(() => {
      this._refreshing = null
    })
    return this._refreshing
  }

  /**
   * Gives the state of every launcher for the window.
   * @returns The launchers, in the order of the configuration.
   */
  list (): LauncherState[] {
    return this._config.launchers.map(launcher => {
      const unavailable = this.unavailableReason(launcher.wsl)
      const state = this._states.get(launcher.slug)
      return {
        slug: launcher.slug,
        label: launcher.name ?? launcher.slug,
        host: this.hostOf(launcher),
        hostLabel: hostLabel(this.hostOf(launcher)),
        status: unavailable ? 'unavailable' : this.statusOf(state),
        message: unavailable ?? state?.failure ?? (state?.unreadable ? UNREADABLE_MESSAGE : null) ?? (this._kept.has(launcher.slug) ? KEPT_MESSAGE : null)
      }
    })
  }

  /**
   * Finds the devtools started by the launchers that run, or that are being started or stopped.
   * @param candidates The devtools.
   * @returns The launcher of each devtool started by one, by devtool key.
   */
  match (candidates: readonly MatchCandidate[]): Map<string, string> {
    return matchLaunchers(this._config.launchers.map(launcher => {
      const state = this._states.get(launcher.slug)
      const group = state?.group.running ? state.group.group : state?.busy ? state.lastGroup : null
      return { slug: launcher.slug, host: this.hostOf(launcher), group: this.unavailableReason(launcher.wsl) ? null : group ?? null }
    }), candidates)
  }

  /**
   * Tells whether a launcher of the configuration is running or being started or stopped, so that its devtool is
   * waited for.
   * @param slug The launcher.
   * @returns True while it is configured and its process group runs or an action is in progress.
   */
  isHeld (slug: string): boolean {
    const state = this._states.get(slug)
    const configured = this._config.launchers.some(launcher => launcher.slug === slug)
    return configured && !!state && (state.busy !== null || state.group.running)
  }

  /**
   * Starts a launcher.
   * @param slug The launcher.
   * @returns Resolves once started with the failure, also kept as the message of the launcher, null on success.
   */
  startLauncher (slug: string): Promise<string | null> {
    return this.act(slug, 'starting', async (launcher, runtime) => {
      this.stateOf(slug).startAskedAt = Date.now()
      await this.startWith(launcher, runtime)
    })
  }

  /**
   * Stops a launcher.
   * @param slug The launcher.
   * @returns Resolves once stopped with the failure, also kept as the message of the launcher, null on success.
   */
  stopLauncher (slug: string): Promise<string | null> {
    return this.act(slug, 'stopping', async (launcher, runtime) => {
      await runtime.stop(launcher.slug)
      this.markStopped(slug)
    })
  }

  /**
   * Stops then starts a launcher; one that runs with a definition no longer in the configuration can only be stopped.
   * @param slug The launcher.
   * @returns Resolves once started again with the failure, also kept as the message of the launcher, null on success.
   */
  restartLauncher (slug: string): Promise<string | null> {
    return this.act(slug, 'stopping', async (launcher, runtime) => {
      if (this._kept.has(slug)) {
        throw new Error('Its configuration was removed or changed where it runs: stop it instead of restarting it.')
      }
      await runtime.stop(launcher.slug)
      this.markStopped(slug)
      const state = this.stateOf(slug)
      state.busy = 'starting'
      state.startAskedAt = Date.now()
      this.emit('change')
      await this.startWith(launcher, runtime)
    })
  }

  /**
   * Starts a launcher, with the newest release of its line of Node.js when the application manages it, then tells
   * that its log was written again from the start, whether the start succeeded or not.
   * @param launcher The launcher.
   * @param runtime Its runtime.
   * @returns Resolves once started.
   */
  private async startWith (launcher: LauncherConfig, runtime: LauncherRuntime): Promise<void> {
    try {
      const choice = launcher.type === 'devtool' ? nodeChoice(launcher.node) : null
      const release = choice?.kind === 'managed' ? await this._options.nodeRelease?.(choice.major).catch(() => null) ?? null : null
      await runtime.start(launcher, release)
    } finally {
      this.emit('started', launcher.slug)
    }
  }

  /**
   * Follows the log of a launcher.
   * @param slug The launcher.
   * @param listener Receives the output.
   * @returns The follower, null when the launcher is unknown or cannot run here.
   */
  followLogs (slug: string, listener: LogListener): LogFollower | null {
    const launcher = this._config.launchers.find(item => item.slug === slug)
    const runtime = launcher ? this.runtimeOf(launcher) : null
    return runtime ? runtime.followLogs(slug, listener) : null
  }

  /**
   * Writes the launchers of the settings form into the configuration file, then reads it again, one save at a time.
   * A running launcher can be neither removed, renamed nor moved to another machine, and a file changed since the form
   * read it is not written.
   * @param drafts The launchers.
   * @param stamp The stamp of the content the form was read from.
   * @returns Whether the file was written, and the problems that prevented it.
   */
  save (drafts: readonly LauncherDraft[], stamp: string): Promise<SaveResult> {
    return this.serialized(async (): Promise<SaveResult> => {
      await this.refresh()
      const problems = this._config.launchers.flatMap(launcher => {
        if (!this.isHeld(launcher.slug) || this._kept.has(launcher.slug)) {
          return []
        }
        const draft = drafts.find(item => item.slug === launcher.slug)
        if (!draft) {
          return [{ path: `launchers.${launcher.slug}`, message: 'it is running: stop it before removing or renaming it' }]
        }
        const distro = draft.wsl.trim().toLowerCase() || null
        return distro === (launcher.wsl?.toLowerCase() ?? null) ? [] : [{ path: `launchers.${launcher.slug}.wsl`, message: 'it is running: stop it before changing where it runs' }]
      })
      if (problems.length) {
        return { saved: false, problems }
      }
      const result = await saveLaunchers(this._options.configFile, drafts, stamp)
      if (result.saved) {
        await this.refresh()
      }
      return result
    })
  }

  /**
   * Lists the versions of a kind installed where a launcher would run.
   * @param wsl The WSL distribution of the launcher, empty for this machine.
   * @param kind The kind of versions.
   * @returns The versions, newest first.
   * @throws When the launcher cannot run there, or the versions could not be read.
   */
  async installedVersions (wsl: string, kind: InstallKind): Promise<string[]> {
    return listInstalls(this.hostRuntime(this.distroOf(wsl)), kind)
  }

  /**
   * Lists the node programs where a launcher would run.
   * @param wsl The WSL distribution of the launcher, empty for this machine.
   * @returns The node programs.
   * @throws When the launcher cannot run there, or the programs could not be listed.
   */
  async nodePrograms (wsl: string): Promise<NodePrograms> {
    return listNodePrograms(this.hostRuntime(this.distroOf(wsl)))
  }

  /**
   * Lists the versions of the devtool and of Node.js installed on this machine and in each WSL distribution of the
   * launchers, with the launchers that run each version.
   * @returns The versions of each machine.
   */
  async installs (): Promise<HostInstalls[]> {
    const hosts = new Map<string, string | null>()
    if (this._options.platform !== 'win32') {
      hosts.set('local', null)
    }
    for (const launcher of this._config.launchers) {
      if (launcher.wsl && ![...hosts.keys()].some(host => host.toLowerCase() === this.hostOf(launcher).toLowerCase())) {
        hosts.set(this.hostOf(launcher), launcher.wsl)
      }
    }
    return Promise.all([...hosts].map(async ([host, wsl]): Promise<HostInstalls> => {
      try {
        const runtime = this.hostRuntime(wsl)
        const [devtools, nodes] = await Promise.all([listInstalls(runtime, 'devtool'), listInstalls(runtime, 'node')])
        const installs = [
          ...devtools.map(version => ({ kind: 'devtool' as const, version, usedBy: this.usersOf(host, 'devtool', version, nodes) })),
          ...nodes.map(version => ({ kind: 'node' as const, version, usedBy: this.usersOf(host, 'node', version, nodes) }))
        ]
        return { host, hostLabel: hostLabel(host), installs, error: null }
      } catch (error) {
        return { host, hostLabel: hostLabel(host), installs: [], error: error instanceof Error ? error.message : String(error) }
      }
    }))
  }

  /**
   * Removes a version installed by the application from a machine, one save or removal at a time: refused while a
   * launcher of the configuration runs it or a process of the machine runs it.
   * @param host The machine, `local` or `wsl:<distro>`.
   * @param kind The kind of the version.
   * @param version The version.
   * @returns Resolves once removed, also when it was already gone.
   * @throws When the version is used, or cannot be removed.
   */
  removeInstall (host: string, kind: InstallKind, version: string): Promise<void> {
    return this.serialized(async () => {
      const distro = host === 'local' ? null : host.startsWith('wsl:') ? host.slice(4) : ''
      if ((kind !== 'devtool' && kind !== 'node') || !isInstallVersion(kind, version) || (distro !== null && !DISTRO.test(distro))) {
        throw new Error('Unknown version.')
      }
      const name = kind === 'devtool' ? `The devtool ${version}` : `Node.js ${version}`
      await this.refresh()
      const runtime = this.hostRuntime(distro)
      const users = this.usersOf(host, kind, version, kind === 'node' ? await listInstalls(runtime, 'node') : [])
      if (users.length) {
        throw new Error(`${name} is used by ${users.join(', ')}: change their settings first.`)
      }
      if (await removeInstall(runtime, kind, version) === 'in-use') {
        throw new Error(`${name} is running: stop it first.`)
      }
    })
  }

  /**
   * Gives the host a launcher runs on.
   * @param launcher The launcher.
   * @returns `wsl:<distro>` or `local`.
   */
  hostOf (launcher: LauncherConfig): string {
    return launcher.wsl ? `wsl:${launcher.wsl}` : 'local'
  }

  /**
   * Runs a task once the saves and removals asked before it ended.
   * @param task The task.
   * @returns The outcome of the task.
   */
  private serialized<T> (task: () => Promise<T>): Promise<T> {
    const next = this._saving.then(task)
    this._saving = next.catch(() => {})
    return next
  }

  /**
   * Lists the labels of the devtool launchers of a machine that run a version, those kept running with a definition no
   * longer in the configuration included: a version of the devtool they name, or the newest installed release of a
   * line of Node.js they run on.
   * @param host The machine.
   * @param kind The kind of the version.
   * @param version The version.
   * @param nodes The releases of Node.js installed on the machine, newest first.
   * @returns The labels.
   */
  private usersOf (host: string, kind: InstallKind, version: string, nodes: readonly string[]): string[] {
    return this._config.launchers
      .filter(launcher => {
        if (launcher.type !== 'devtool' || this.hostOf(launcher).toLowerCase() !== host.toLowerCase()) {
          return false
        }
        if (kind === 'devtool') {
          return launcher.version === version
        }
        const choice = nodeChoice(launcher.node)
        return choice.kind === 'managed' && nodes.find(node => majorOf(node) === choice.major) === version
      })
      .map(launcher => launcher.name ?? launcher.slug)
  }

  /**
   * Reads the WSL distribution of a launcher as the settings give it.
   * @param wsl The distribution, empty for this machine.
   * @returns The distribution, null for this machine.
   * @throws When it is not a distribution name.
   */
  private distroOf (wsl: string): string | null {
    const distro = wsl.trim()
    if (distro && !DISTRO.test(distro)) {
      throw new Error('the WSL distribution must be a name, such as Ubuntu')
    }
    return distro || null
  }

  /**
   * Tells why launchers of a machine cannot run on this platform.
   * @param wsl The WSL distribution running them, null for this machine.
   * @returns The reason, null when they can run.
   */
  private unavailableReason (wsl: string | null): string | null {
    if (wsl && this._options.platform !== 'win32') {
      return 'Runs inside WSL, on Windows only.'
    }
    if (!wsl && this._options.platform === 'win32') {
      return 'On Windows, set wsl to the WSL distribution that runs it.'
    }
    if (wsl && !this._options.wsl) {
      return 'wsl.exe is not available.'
    }
    return null
  }

  /**
   * Gives the runtime of a launcher.
   * @param launcher The launcher.
   * @returns The runtime, null when the launcher cannot run on this platform.
   */
  private runtimeOf (launcher: LauncherConfig): LauncherRuntime | null {
    return this.unavailableReason(launcher.wsl) ? null : this.hostRuntime(launcher.wsl)
  }

  /**
   * Gives the runtime of a machine, created once per WSL distribution.
   * @param wsl The WSL distribution, null for this machine.
   * @returns The runtime.
   * @throws When launchers of the machine cannot run on this platform.
   */
  private hostRuntime (wsl: string | null): LauncherRuntime {
    const unavailable = this.unavailableReason(wsl)
    if (unavailable) {
      throw new Error(unavailable)
    }
    const { wsl: client, timing } = this._options
    if (!wsl || !client) {
      return this._local
    }
    const key = wsl.toLowerCase()
    let runtime = this._wsl.get(key)
    if (!runtime) {
      runtime = new WslRuntime(wsl, client, timing ?? { graceMs: STOP_GRACE_MS, pollMs: STOP_POLL_MS })
      this._wsl.set(key, runtime)
    }
    return runtime
  }

  /**
   * Gives the state kept for a launcher, creating it.
   * @param slug The launcher.
   * @returns The state.
   */
  private stateOf (slug: string): RunState {
    let state = this._states.get(slug)
    if (!state) {
      state = { group: { running: false, startedAt: null, group: null, exitedAt: null }, lastGroup: null, busy: null, actions: 0, failure: null, unreadable: false, startAskedAt: null }
      this._states.set(slug, state)
    }
    return state
  }

  /**
   * Notes that a launcher was stopped on purpose, so that its end is not reported as a failure.
   * @param slug The launcher.
   */
  private markStopped (slug: string): void {
    const state = this.stateOf(slug)
    state.group = { running: false, startedAt: null, group: null, exitedAt: null }
    state.startAskedAt = null
  }

  /**
   * Gives the status shown for a launcher.
   * @param state Its state, undefined before the first read.
   * @returns The status.
   */
  private statusOf (state: RunState | undefined): LauncherStatus {
    if (!state) {
      return 'stopped'
    }
    if (state.busy) {
      return state.busy
    }
    if (state.group.running) {
      return 'running'
    }
    return state.startAskedAt !== null && Date.now() - state.startAskedAt < START_WINDOW_MS ? 'starting' : 'stopped'
  }

  /**
   * Runs an action on a launcher after the previous action on it, keeping its failure as its message; the launcher
   * shows busy until its state is read again after the action.
   * @param slug The launcher.
   * @param busy The status shown meanwhile.
   * @param action The action.
   * @returns Resolves once done with the failure of the action, null when it succeeded or did not run; never rejects.
   */
  private act (slug: string, busy: 'starting' | 'stopping', action: (launcher: LauncherConfig, runtime: LauncherRuntime) => Promise<void>): Promise<string | null> {
    const previous = this._locks.get(slug) ?? Promise.resolve(null)
    const next = previous.then(async (): Promise<string | null> => {
      const launcher = this._config.launchers.find(item => item.slug === slug)
      const runtime = launcher ? this.runtimeOf(launcher) : null
      if (!launcher || !runtime) {
        return null
      }
      const state = this.stateOf(slug)
      state.actions++
      state.busy = busy
      state.failure = null
      let failure: string | null = null
      try {
        this.emit('change')
        await action(launcher, runtime)
      } catch (error) {
        failure = error instanceof Error ? error.message : String(error)
        state.failure = failure
        state.startAskedAt = null
      }
      try {
        await this.refresh()
      } finally {
        state.busy = null
        state.lastGroup = state.group.running ? state.group.group : null
        state.actions++
        this.applyConfig()
      }
      this.emit('change')
      return failure
    }).catch(() => null)
    this._locks.set(slug, next)
    void next.finally(() => {
      if (this._locks.get(slug) === next) {
        this._locks.delete(slug)
      }
    })
    return next
  }

  /**
   * Reads the configuration file again when its size or date changed. While its YAML does not parse, the launchers
   * read before are kept, so that running ones can still be stopped.
   */
  private async readConfig (): Promise<void> {
    const stat = await fs.stat(this._options.configFile).catch(() => null)
    const stamp = stat ? `${stat.size}:${stat.mtimeMs}` : 'missing'
    if (stamp === this._configStamp) {
      return
    }
    this._configStamp = stamp
    const config = await loadConfig(this._options.configFile)
    this._loaded = config.editable ? config : { ...config, launchers: this._loaded.launchers }
    this.emit('change')
  }

  /**
   * Gives the launchers of the file, plus each running launcher that the file no longer holds, or holds on another
   * machine or under a key differing only by case: it keeps the definition it runs with until it stops, so that it
   * can still be stopped.
   */
  private applyConfig (): void {
    const file = this._loaded.launchers
    const kept = this._config.launchers.filter(launcher => this.isHeld(launcher.slug) && !file.some(next => next.slug === launcher.slug && this.hostOf(next).toLowerCase() === this.hostOf(launcher).toLowerCase()))
    const keptKeys = new Set(kept.map(launcher => launcher.slug.toLowerCase()))
    const launchers = [...file.filter(launcher => !keptKeys.has(launcher.slug.toLowerCase())), ...kept]
    const changed = launchers.length !== this._config.launchers.length || launchers.some((launcher, index) => launcher !== this._config.launchers[index])
    this._kept = new Set(kept.map(launcher => launcher.slug))
    this._config = { ...this._loaded, launchers }
    if (changed) {
      this.emit('change')
    }
  }

  /**
   * Reads the state of every launcher that can run here, one read per runtime. The read of a launcher on which an
   * action began or ended meanwhile is dropped: it may predate the action.
   */
  private async readStates (): Promise<void> {
    const byRuntime = new Map<LauncherRuntime, string[]>()
    for (const launcher of this._config.launchers) {
      const runtime = this.runtimeOf(launcher)
      if (runtime) {
        byRuntime.set(runtime, [...byRuntime.get(runtime) ?? [], launcher.slug])
      }
    }
    let changed = false
    await Promise.all([...byRuntime].map(async ([runtime, slugs]) => {
      const actions = new Map(slugs.map(slug => [slug, this.stateOf(slug).actions]))
      const groups = await runtime.status(slugs)
      for (const slug of slugs) {
        const state = this.stateOf(slug)
        if (state.unreadable !== !groups) {
          state.unreadable = !groups
          changed = true
        }
      }
      for (const [slug, group] of groups ?? []) {
        const state = this.stateOf(slug)
        if (state.actions !== actions.get(slug)) {
          continue
        }
        const failure = this.failureOf(state, group)
        if (failure !== null) {
          state.failure = failure
          state.startAskedAt = null
          changed = true
        } else if (group.running && !state.group.running && !state.busy && state.failure !== null) {
          state.failure = null
          changed = true
        }
        if (state.group.running !== group.running || state.group.group !== group.group) {
          changed = true
        }
        state.group = group
        if (group.running) {
          state.lastGroup = group.group
          state.startAskedAt = null
        } else if (!state.busy) {
          state.lastGroup = null
        }
      }
    }))
    if (changed) {
      this.emit('change')
    }
  }

  /**
   * Tells why a launcher's command ended without being asked to: it exited after starting, or it never recorded its
   * process group in time.
   * @param state What was known of the launcher.
   * @param group What is read now.
   * @returns The message, null when nothing ended unexpectedly.
   */
  private failureOf (state: RunState, group: GroupState): string | null {
    if (group.running || state.busy) {
      return null
    }
    if (state.group.running) {
      return 'The command ended outside the application: see its logs.'
    }
    if (state.startAskedAt === null) {
      return null
    }
    if (group.exitedAt !== null && group.exitedAt >= state.startAskedAt - CLOCK_SKEW_MS) {
      return 'The command exited right after starting: see its logs.'
    }
    return Date.now() - state.startAskedAt > START_WINDOW_MS ? 'The command did not start: see its logs.' : null
  }
}
