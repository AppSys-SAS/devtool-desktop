import { type FSWatcher, watch } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { type DevtoolInstance, INSTANCE_FILE, parseInstance } from './instances'
import { groupsScript, signalScript, wslInstancesScript } from './launchers/scripts'
import { hostEnvironment, runProcess } from './process'
import type { WslClient } from './wsl'

/** Id of this machine as a host. */
export const LOCAL_HOST = 'local'

/** Largest instance file read. */
const MAX_INSTANCE_BYTES = 64 * 1024

/** Longest wait for the devtools of a WSL distribution. */
const WSL_LIST_TIMEOUT_MS = 10_000

/** Longest wait for the process groups of local devtools. */
const GROUPS_TIMEOUT_MS = 5000

/** Distributions of Docker Desktop, which never run devtools. */
const DOCKER_DISTROS = /^docker-desktop(-data)?$/i

/** A devtool listed by a host, with the process group of its process. */
export interface ListedInstance {
  instance: DevtoolInstance
  /** The process group of the devtool's process, null when unknown. */
  group: number | null
}

/** A machine running devtools: this one or a WSL distribution. */
export interface Host {
  /** `local` or `wsl:<distro>`. */
  readonly id: string
  /**
   * Lists the devtools whose instance file names a running process.
   * @returns The instances.
   * @throws When the host could not be read.
   */
  list: () => Promise<ListedInstance[]>
  /**
   * Sends SIGINT to a process of the host.
   * @param pid The process.
   * @returns Resolves once sent.
   */
  interrupt: (pid: number) => Promise<void>
}

/** Gives the hosts to read at each discovery round. */
export interface HostSource {
  /**
   * Lists the hosts to read now.
   * @returns The hosts, null when they could not be listed.
   */
  hosts: () => Promise<Host[] | null>
  /**
   * Tells whether a host id belongs to this source.
   * @param hostId The host id.
   * @returns True for the hosts this source lists.
   */
  owns: (hostId: string) => boolean
  /** Stops watching. */
  dispose: () => void
}

/**
 * Gives the label of a host.
 * @param hostId The host id.
 * @returns `Local`, or the distribution followed by `(WSL)`.
 */
export function hostLabel (hostId: string): string {
  return hostId.startsWith('wsl:') ? `${hostId.slice(4)} (WSL)` : 'Local'
}

/**
 * Tells whether a process runs.
 * @param pid The process.
 * @returns True when it runs, even under another user.
 */
export function isProcessAlive (pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/**
 * Lists the devtools of an instances folder whose process runs.
 * @param folder The folder, which may not exist.
 * @param alive Tells whether a process runs.
 * @returns The instances whose file is valid and named after its pid.
 */
export async function readInstances (folder: string, alive: (pid: number) => boolean = isProcessAlive): Promise<DevtoolInstance[]> {
  const names = await fs.readdir(folder).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') {
      return []
    }
    throw error
  })
  const instances = await Promise.all(names.map(async name => {
    const pid = Number(INSTANCE_FILE.exec(name)?.[1])
    if (!pid || !alive(pid)) {
      return null
    }
    try {
      const file = path.join(folder, name)
      const stat = await fs.stat(file)
      if (!stat.isFile() || stat.size > MAX_INSTANCE_BYTES) {
        return null
      }
      const instance = parseInstance(await fs.readFile(file, 'utf8'))
      return instance?.pid === pid ? instance : null
    } catch {
      return null
    }
  }))
  return instances.filter(instance => instance !== null)
}

/**
 * Reads a process group printed by a script.
 * @param text The printed value.
 * @returns The group, null when empty or not a valid group.
 */
function parseGroup (text: string | undefined): number | null {
  const group = Number(text)
  return text && Number.isSafeInteger(group) && group > 1 ? group : null
}

/**
 * Reads the output of a groups script.
 * @param output One `<pid> <group>` line per process.
 * @returns The group of each process whose group is known.
 */
export function parseGroups (output: string): Map<number, number> {
  const groups = new Map<number, number>()
  for (const line of output.split('\n')) {
    const [pid, group] = line.trim().split(' ')
    const parsed = parseGroup(group)
    if (pid && parsed !== null) {
      groups.set(Number(pid), parsed)
    }
  }
  return groups
}

/**
 * Reads a line of the WSL instances script: the pid of the file, the process group, then the content of the file.
 * @param line The line.
 * @returns The instance, null when the line is malformed or the content does not name the same pid.
 */
export function parseListedLine (line: string): ListedInstance | null {
  const match = /^([0-9]+) ([0-9]*) (.*)$/.exec(line.trim())
  if (!match) {
    return null
  }
  const instance = parseInstance(match[3] ?? '')
  return instance?.pid === Number(match[1]) ? { instance, group: parseGroup(match[2]) } : null
}

/**
 * Reads the process groups of local processes.
 * @param pids The processes.
 * @param env The environment of the shell.
 * @returns The group of each process whose group is known, none on Windows.
 */
export async function readGroups (pids: readonly number[], env: NodeJS.ProcessEnv = hostEnvironment(process.env)): Promise<Map<number, number>> {
  if (!pids.length || process.platform === 'win32') {
    return new Map()
  }
  const result = await runProcess('/bin/sh', ['-c', groupsScript(pids)], { timeoutMs: GROUPS_TIMEOUT_MS, env })
  return result.code === 0 ? parseGroups(result.stdout.toString('utf8')) : new Map()
}

/** This machine, its instances folder watched. */
export class LocalHostSource implements HostSource {
  private readonly _folder: string

  private readonly _onChange: () => void

  private _watcher: FSWatcher | null = null

  private readonly _host: Host

  /**
   * Reads and watches an instances folder.
   * @param folder The instances folder, which may not exist yet.
   * @param onChange Called when the folder changes.
   */
  constructor (folder: string, onChange: () => void) {
    this._folder = folder
    this._onChange = onChange
    this._host = {
      id: LOCAL_HOST,
      /**
       * Lists the devtools of the instances folder with their process groups.
       * @returns The instances.
       */
      list: async () => {
        const instances = await readInstances(this._folder)
        const groups = await readGroups(instances.map(instance => instance.pid))
        return instances.map(instance => ({ instance, group: groups.get(instance.pid) ?? null }))
      },
      /**
       * Sends SIGINT to a local process, nothing when it already ended.
       * @param pid The process.
       * @returns Resolves once sent, rejects when it could not be.
       */
      interrupt: async pid => {
        await Promise.resolve()
        try {
          process.kill(pid, 'SIGINT')
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ESRCH') {
            throw error
          }
        }
      }
    }
  }

  /**
   * Lists this machine, watching its instances folder once it exists.
   * @returns The local host.
   */
  hosts (): Promise<Host[]> {
    this.watch()
    return Promise.resolve([this._host])
  }

  /**
   * Tells whether a host id is this machine.
   * @param hostId The host id.
   * @returns True for `local`.
   */
  owns (hostId: string): boolean {
    return hostId === LOCAL_HOST
  }

  /**
   * Stops watching the folder.
   */
  dispose (): void {
    this._watcher?.close()
    this._watcher = null
  }

  /**
   * Watches the instances folder unless already watched; a folder that does not exist yet is tried again at the next
   * round, and a watch that fails is dropped to be set up again.
   */
  private watch (): void {
    if (this._watcher) {
      return
    }
    try {
      const watcher = watch(this._folder, { persistent: false }, () => this._onChange())
      watcher.on('error', () => {
        watcher.close()
        if (this._watcher === watcher) {
          this._watcher = null
        }
      })
      this._watcher = watcher
    } catch {
      this._watcher = null
    }
  }
}

/** The running WSL distributions, never starting one. */
export class WslHostSource implements HostSource {
  private readonly _client: WslClient

  private readonly _hosts = new Map<string, Host>()

  private _running = new Set<string>()

  /**
   * Reads the distributions through `wsl.exe`.
   * @param client Runs `wsl.exe`.
   */
  constructor (client: WslClient) {
    this._client = client
  }

  /**
   * Lists the running distributions as hosts.
   * @returns The hosts, null when `wsl.exe` failed.
   */
  async hosts (): Promise<Host[] | null> {
    const distros = await this._client.runningDistros()
    if (!distros) {
      return null
    }
    this._running = new Set(distros)
    return distros.filter(distro => !DOCKER_DISTROS.test(distro)).map(distro => this.hostOf(distro))
  }

  /**
   * Tells whether a host id is a WSL distribution.
   * @param hostId The host id.
   * @returns True for `wsl:<distro>`.
   */
  owns (hostId: string): boolean {
    return hostId.startsWith('wsl:')
  }

  /**
   * Forgets the distributions listed, which are read again at each round.
   */
  dispose (): void {
    this._running.clear()
  }

  /**
   * Gives the host of a distribution.
   * @param distro The distribution.
   * @returns The host, reading the distribution only while it runs.
   */
  private hostOf (distro: string): Host {
    let host = this._hosts.get(distro)
    if (!host) {
      host = {
        id: `wsl:${distro}`,
        /**
         * Lists the devtools of the distribution, nothing when it was not running at the listing of this round.
         * @returns The instances with their process groups.
         */
        list: async () => {
          if (!this._running.has(distro)) {
            return []
          }
          const result = await this._client.run(distro, wslInstancesScript(), WSL_LIST_TIMEOUT_MS)
          if (result.code !== 0) {
            throw new Error(result.error ?? `wsl.exe exited with ${result.code}`)
          }
          return result.stdout.toString('utf8').split('\n').map(parseListedLine).filter(listed => listed !== null)
        },
        /**
         * Sends SIGINT to a process of the distribution, nothing when the distribution no longer runs.
         * @param pid The process.
         * @returns Resolves once sent.
         * @throws When the running distributions could not be listed, or the signal could not be sent.
         */
        interrupt: async pid => {
          const running = await this._client.runningDistros()
          if (!running) {
            throw new Error('the running WSL distributions could not be listed')
          }
          if (!running.includes(distro)) {
            return
          }
          const result = await this._client.run(distro, signalScript(pid), WSL_LIST_TIMEOUT_MS)
          if (result.code !== 0) {
            throw new Error(result.stderr.toString('utf8').trim() || result.error || `kill exited with ${result.code}`)
          }
        }
      }
      this._hosts.set(distro, host)
    }
    return host
  }
}
