import type { InstallKind, NodeProgram } from '../../shared/api'
import { newestFirst } from '../../shared/devtool'
import { NODE_RELEASE, VERSION } from './config'
import type { LauncherRuntime } from './runtime'
import { installsScript, nodeProgramsScript, removeInstallScript } from './scripts'

/** Longest wait for the list of the installed versions. */
const LIST_TIMEOUT_MS = 10_000

/** Longest wait for the list of the node programs, which runs the login shell. */
const NODE_PROGRAMS_TIMEOUT_MS = 20_000

/** Longest wait for the removal of an installed version. */
const REMOVE_TIMEOUT_MS = 120_000

/** Pattern of the versions of each kind. */
const PATTERNS: Record<InstallKind, RegExp> = { devtool: VERSION, node: NODE_RELEASE }

/** Outcome of removing an installed version. */
export type RemoveOutcome = 'removed' | 'missing' | 'in-use'

/** The node programs of a machine. */
export interface NodePrograms {
  /** The one the login shell finds, null when none. */
  login: NodeProgram | null
  /** Those found in the usual places of installers and version managers. */
  system: NodeProgram[]
}

/**
 * Tells whether a text is a version of a kind, as the application names the folder installing it.
 * @param kind The kind.
 * @param version The text.
 * @returns True for a version of the devtool such as `1.3.1`, or a release of Node.js such as `v24.23.0`.
 */
export function isInstallVersion (kind: InstallKind, version: string): boolean {
  return PATTERNS[kind].test(version)
}

/**
 * Reads the folder names printed by the script listing the installed versions of a kind.
 * @param output The output, one name a line.
 * @param kind The kind.
 * @returns The names that are versions of that kind, newest first.
 */
export function parseInstalls (output: string, kind: InstallKind): string[] {
  return output.split('\n').map(line => line.trim()).filter(line => isInstallVersion(kind, line)).sort(newestFirst)
}

/**
 * Lists the versions of a kind installed on a machine.
 * @param runtime The machine.
 * @param kind The kind.
 * @returns The versions, newest first.
 * @throws When they could not be read.
 */
export async function listInstalls (runtime: LauncherRuntime, kind: InstallKind): Promise<string[]> {
  const result = await runtime.runScript(installsScript(runtime.dataFolder, kind), LIST_TIMEOUT_MS)
  if (result.code !== 0) {
    throw new Error('the installed versions could not be read')
  }
  return parseInstalls(result.stdout.toString('utf8'), kind)
}

/**
 * Reads the outcome printed by the script removing an installed version.
 * @param output The output.
 * @param code The exit code of the script.
 * @returns The outcome.
 * @throws When the processes could not be listed, the removal failed, or it left files behind.
 */
export function parseRemoveOutcome (output: string, code: number | null): RemoveOutcome {
  const outcome = output.trim().split('\n').pop()
  if (code === 0 && (outcome === 'removed' || outcome === 'missing' || outcome === 'in-use')) {
    return outcome
  }
  const reasons = new Map([
    ['unknown', 'the running processes could not be listed, so the version was kept'],
    ['partly-removed', 'the version is no longer installed, but some of its files could not be deleted: a later install deletes them']
  ])
  throw new Error(reasons.get(outcome ?? '') ?? 'the version could not be removed')
}

/**
 * Removes a version installed on a machine, unless a process of the machine runs it.
 * @param runtime The machine.
 * @param kind The kind of the version.
 * @param version The version.
 * @returns What happened.
 * @throws When the version is not one of that kind, the processes could not be listed, or the removal failed.
 */
export async function removeInstall (runtime: LauncherRuntime, kind: InstallKind, version: string): Promise<RemoveOutcome> {
  if (!isInstallVersion(kind, version)) {
    throw new Error('unknown version')
  }
  const result = await runtime.runScript(removeInstallScript(runtime.dataFolder, kind, version), REMOVE_TIMEOUT_MS)
  return parseRemoveOutcome(result.stdout.toString('utf8'), result.code)
}

/**
 * Reads the lines printed by the script listing the node programs of a machine.
 * @param output The output: `<where>\t<path>\t<version>` lines, `<where>` being `login` or `system`.
 * @returns The node programs, each path once, those of the usual places in the order found.
 */
export function parseNodePrograms (output: string): NodePrograms {
  const programs: NodePrograms = { login: null, system: [] }
  const seen = new Set<string>()
  for (const line of output.split('\n')) {
    const [where, path, version = ''] = line.split('\t')
    if (!path?.startsWith('/') || (where !== 'login' && where !== 'system')) {
      continue
    }
    const program = { path, version: /^v[0-9]+\.[0-9]+\.[0-9]+/.test(version.trim()) ? version.trim() : null }
    if (where === 'login') {
      programs.login = program
    } else if (!seen.has(path)) {
      seen.add(path)
      programs.system.push(program)
    }
  }
  return programs
}

/**
 * Lists the node programs of a machine.
 * @param runtime The machine.
 * @returns The node programs.
 * @throws When they could not be read.
 */
export async function listNodePrograms (runtime: LauncherRuntime): Promise<NodePrograms> {
  const result = await runtime.runScript(nodeProgramsScript(), NODE_PROGRAMS_TIMEOUT_MS)
  if (result.code !== 0) {
    throw new Error('the node programs could not be listed')
  }
  return parseNodePrograms(result.stdout.toString('utf8'))
}
