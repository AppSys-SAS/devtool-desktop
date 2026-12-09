import type { LauncherPorts } from './api'

/** Oldest major version of Node.js the devtool runs on. */
export const MIN_NODE_MAJOR = 24

/** Configuration folder of the devtool when none is given. */
export const DEFAULT_CONFIG_FOLDER = '~/.config/appsys/devtool'

/** Ports the devtool uses when neither its command line nor its configuration gives others. */
export const DEFAULT_PORTS: Required<LauncherPorts> = { server: 6730, loadBalancer: 6731, dns: 53 }

/**
 * Splits a version into its numbers and its preview label.
 * @param version The version, such as `1.3.1`, `v24.23.0` or `2.0.0-beta.1`.
 * @returns The major, minor and patch numbers, and the preview label, empty for a release.
 */
function versionParts (version: string): [number, number, number, string] {
  const [release = '', preview = ''] = version.replace(/^v/, '').split(/-(.*)/s)
  const [major = 0, minor = 0, patch = 0] = release.split('.').map(Number)
  return [major, minor, patch, preview]
}

/**
 * Orders two versions newest first: by numbers, a release before its previews, previews by their label.
 * @param a A version.
 * @param b Another version.
 * @returns A negative number when `a` is newer, positive when `b` is, zero when equal.
 */
export function newestFirst (a: string, b: string): number {
  const left = versionParts(a)
  const right = versionParts(b)
  for (let index = 0; index < 3; index++) {
    const difference = (right[index] as number) - (left[index] as number)
    if (difference !== 0) {
      return difference
    }
  }
  if (left[3] === right[3]) {
    return 0
  }
  if (!left[3] || !right[3]) {
    return left[3] ? 1 : -1
  }
  return right[3].localeCompare(left[3])
}

/**
 * Gives the major number of a version.
 * @param version The version, such as `v24.23.0`.
 * @returns Its major number.
 */
export function majorOf (version: string): number {
  return versionParts(version)[0]
}
