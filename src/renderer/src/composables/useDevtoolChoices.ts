import { type MaybeRefOrGetter, computed, shallowRef, toValue, watch } from 'vue'
import type { DevtoolVersions, NodeChoices } from '../../../shared/api'
import { MIN_NODE_MAJOR, majorOf, newestFirst } from '../../../shared/devtool'

/** An option of a menu. */
export interface ChoiceOption {
  value: string
  label: string
  disabled?: boolean
}

/** Options of the menu of the Node.js of a launcher, by group. */
export interface NodeOptions {
  login: ChoiceOption
  managed: ChoiceOption[]
  system: ChoiceOption[]
}

/** Wait before reading the choices of another WSL distribution being typed. */
const TYPING_DELAY_MS = 400

/** What the choices of a devtool launcher follow. */
export interface DevtoolChoicesOptions {
  /** The WSL distribution of the launcher, empty for this machine. */
  wsl: MaybeRefOrGetter<string>
  /** Whether the choices are needed, read only then. */
  enabled: MaybeRefOrGetter<boolean>
  /** The version of the launcher, always offered. */
  version: MaybeRefOrGetter<string>
  /** The Node.js of the launcher, always offered. */
  node: MaybeRefOrGetter<string>
}

/**
 * Gives the message of a failure.
 * @param error The failure.
 * @returns Its message.
 */
function messageOf (error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Lists the versions of the devtool offered: those published and installed, and the current one, newest first.
 * @param versions The versions read, null before.
 * @param current The version of the launcher.
 * @returns The options.
 */
export function versionOptions (versions: DevtoolVersions | null, current: string): ChoiceOption[] {
  const available = versions?.available ?? []
  const installed = versions?.installed ?? []
  return [...new Set([...available, ...installed, current.trim()].filter(Boolean))].sort(newestFirst).map(version => {
    const notes = [version === available[0] ? 'latest' : '', installed.includes(version) ? 'installed' : ''].filter(Boolean)
    return { value: version, label: notes.length ? `${version} (${notes.join(', ')})` : version }
  })
}

/**
 * Lists the Node.js offered: that of the login shell, the lines the application installs, and the node programs
 * found; a program too old or without version cannot be chosen unless it is the current one, which is always offered.
 * @param choices The choices read, null before.
 * @param current The Node.js of the launcher.
 * @returns The options, by group.
 */
export function nodeOptions (choices: NodeChoices | null, current: string): NodeOptions {
  const value = current.trim()
  const login = choices?.login
  const managed = new Map<number, { latest: string | null, installed: string | null }>()
  for (const line of choices?.managed ?? []) {
    managed.set(line.major, { latest: line.latest, installed: null })
  }
  for (const release of choices?.installed ?? []) {
    const major = majorOf(release)
    const line = managed.get(major) ?? { latest: null, installed: null }
    if (major >= MIN_NODE_MAJOR && line.installed === null) {
      managed.set(major, { ...line, installed: release })
    }
  }
  if (/^[0-9]+$/.test(value) && !managed.has(Number(value))) {
    managed.set(Number(value), { latest: null, installed: null })
  }
  const system: ChoiceOption[] = (choices?.system ?? []).map(program => ({
    value: program.path,
    label: `${program.version ?? 'unknown version'}: ${program.path}`,
    disabled: program.path !== value && (program.version === null || majorOf(program.version) < MIN_NODE_MAJOR)
  }))
  if (value && !/^[0-9]+$/.test(value) && !system.some(option => option.value === value)) {
    system.unshift({ value, label: value })
  }
  return {
    login: { value: '', label: login ? `Login shell: ${login.version ?? 'unknown version'}, ${login.path}` : 'Login shell: no node found' },
    managed: [...managed].sort(([a], [b]) => b - a).map(([major, { latest, installed }]) => {
      const notes = [installed ?? '', latest && latest !== installed ? `${latest} ${installed ? 'on the next start' : 'installed on the first start'}` : ''].filter(Boolean)
      return { value: String(major), label: `Node.js ${major}${notes.length ? `: ${notes.join(', ')}` : ''}` }
    }),
    system
  }
}

/**
 * Reads what a devtool launcher can run where it runs: the versions of the devtool and the Node.js, read again when its
 * WSL distribution changes.
 * @param options What the choices follow.
 * @returns The versions and Node.js read, their options, and why some could not be read.
 */
export function useDevtoolChoices (options: DevtoolChoicesOptions) {
  const versions = shallowRef<DevtoolVersions | null>(null)
  const node = shallowRef<NodeChoices | null>(null)
  const loading = shallowRef(false)

  watch(() => [toValue(options.enabled), toValue(options.wsl).trim()] as const, ([enabled, wsl], _previous, onCleanup) => {
    if (!enabled) {
      return
    }
    let cancelled = false
    const timer = setTimeout(() => {
      loading.value = true
      void Promise.allSettled([window.desktop.devtoolVersions(wsl), window.desktop.nodeChoices(wsl)]).then(([readVersions, readNode]) => {
        if (cancelled) {
          return
        }
        versions.value = readVersions.status === 'fulfilled' ? readVersions.value : { available: [], installed: [], error: messageOf(readVersions.reason) }
        node.value = readNode.status === 'fulfilled' ? readNode.value : { login: null, managed: [], installed: [], system: [], error: messageOf(readNode.reason) }
        loading.value = false
      })
    }, versions.value ? TYPING_DELAY_MS : 0)
    onCleanup(() => {
      cancelled = true
      clearTimeout(timer)
      loading.value = false
    })
  }, { immediate: true })

  const versionChoices = computed(() => versionOptions(versions.value, toValue(options.version)))
  const nodeChoices = computed(() => nodeOptions(node.value, toValue(options.node)))
  const errors = computed(() => [versions.value?.error, node.value?.error].filter((error): error is string => !!error))

  return {
    versions: computed(() => versions.value),
    node: computed(() => node.value),
    loading: computed(() => loading.value),
    versionChoices,
    nodeChoices,
    errors
  }
}
