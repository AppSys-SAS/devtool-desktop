import fs from 'node:fs/promises'
import { type ScalarTag, type Tags, isMap, isNode, isScalar, parseDocument, visit } from 'yaml'
import type { ConfigProblem, LauncherPorts } from '../../shared/api'
import { DEFAULT_CONFIG_FOLDER, MIN_NODE_MAJOR } from '../../shared/devtool'

/** What every launcher of the configuration has, validated. */
interface LauncherBase {
  /** Key of the launcher, naming its log and process group files. */
  slug: string
  /** Label shown instead of the slug. */
  name: string | null
  ports: LauncherPorts
  env: Record<string, string>
  /** WSL distribution running the command, on Windows. */
  wsl: string | null
}

/** A launcher running a command of its own. */
export interface CommandLauncherConfig extends LauncherBase {
  type: 'command'
  /** Folder the command runs in; `~` is the home folder. */
  folder: string
  /** Program and arguments. */
  command: string[]
}

/** A launcher running a version of the devtool that the application installs. */
export interface DevtoolLauncherConfig extends LauncherBase {
  type: 'devtool'
  /** The version of the devtool, such as `1.3.1`. */
  version: string
  /** The configuration folder of the devtool; `~` is the home folder. */
  configFolder: string
  /**
   * The Node.js running the devtool: a major version managed by the application, such as `24`, the path of a node
   * program, or null for the one of the login shell.
   */
  node: string | null
}

/** A launcher of the configuration, validated. */
export type LauncherConfig = CommandLauncherConfig | DevtoolLauncherConfig

/** The configuration file, read. */
export interface LoadedConfig {
  file: string
  /** The text of the file, empty when it does not exist. */
  text: string
  /** Whether the YAML parses, so that the file can be edited. */
  editable: boolean
  launchers: LauncherConfig[]
  problems: ConfigProblem[]
}

/** Pattern of a launcher key. */
export const SLUG = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/

/** Pattern of a WSL distribution name. */
export const DISTRO = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/

/** Pattern of an environment variable name. */
export const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/

/** Command line options receiving each port. */
export const PORT_OPTIONS: Record<keyof LauncherPorts, string> = {
  server: '--server-port',
  loadBalancer: '--load-balancer-port',
  dns: '--dns-port'
}

/** Pattern of a version of the devtool: a release, or a preview such as `2.0.0-beta.1`. */
export const VERSION = /^[0-9]{1,9}\.[0-9]{1,9}\.[0-9]{1,9}(-[0-9A-Za-z.-]{1,64})?$/

/** Name of the package of the devtool on npm. */
export const DEVTOOL_PACKAGE = '@appsys-sas/devtool'

/** Pattern of a release of Node.js, such as `v24.23.0`. */
export const NODE_RELEASE = /^v[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4}$/

/** Keys of a launcher, by type, every type having the common keys. */
const LAUNCHER_KEYS: Record<LauncherConfig['type'], ReadonlySet<string>> = {
  command: new Set(['type', 'name', 'folder', 'command', 'ports', 'env', 'wsl']),
  devtool: new Set(['type', 'name', 'version', 'configFolder', 'node', 'ports', 'env', 'wsl'])
}

/** Message of a key that the type of its launcher does not have. */
const UNKNOWN_KEY_MESSAGES: Record<LauncherConfig['type'], string> = {
  command: 'unknown key: use type, name, folder, command, ports, env or wsl',
  devtool: 'unknown key: a devtool launcher has type, name, version, configFolder, node, ports, env and wsl'
}

/**
 * Tells whether a text is a home-relative or absolute path.
 * @param value The text.
 * @returns True for `~`, a path starting with `~/`, or an absolute path, without NUL.
 */
function isUserPath (value: string): boolean {
  return !value.includes('\0') && (value.startsWith('/') || value === '~' || value.startsWith('~/'))
}

/**
 * Tells which Node.js a devtool launcher runs with.
 * @param node The `node` value of the launcher, trimmed.
 * @returns The line of Node.js managed by the application, the path of a node program, or the one of the login shell.
 */
export function nodeChoice (node: string | null): { kind: 'managed', major: number } | { kind: 'path', path: string } | { kind: 'login' } {
  if (node === null) {
    return { kind: 'login' }
  }
  return /^[0-9]+$/.test(node) ? { kind: 'managed', major: Number(node) } : { kind: 'path', path: node }
}

/** Tags of the numbers of the YAML core schema. */
const NUMBER_TAGS = new Set(['tag:yaml.org,2002:int', 'tag:yaml.org,2002:float'])

/** Tag of the texts of the YAML core schema. */
const TEXT_TAG = 'tag:yaml.org,2002:str'

/**
 * Makes the scalars of a schema keep their text when written back: a number whose value has not changed is written
 * as it was read, such as `007`, `1e3` or `0x1F`, instead of its canonical form, and so is a key written without
 * quotes, such as `123`, which keys read as text never need.
 * @param tags The tags of the schema.
 * @returns The same tags, those of numbers and texts writing their source text back.
 */
function keepWrittenText (tags: Tags): Tags {
  const numbers = tags.filter((tag): tag is ScalarTag => typeof tag === 'object' && NUMBER_TAGS.has(tag.tag) && !('collection' in tag && tag.collection))
  /**
   * Tells whether a source text reads as a value.
   * @param source The source text.
   * @param value The value.
   * @returns True when a number tag of the schema reads the text as that value.
   */
  const readsAs = (source: string, value: unknown): boolean => numbers.some(tag => {
    if (!tag.test?.test(source)) {
      return false
    }
    const read = tag.resolve(source, () => {}, {})
    return Object.is(isScalar(read) ? read.value : read, value)
  })
  return tags.map(tag => {
    const isNumber = numbers.includes(tag as ScalarTag)
    if (!isNumber && (typeof tag !== 'object' || tag.tag !== TEXT_TAG || ('collection' in tag && tag.collection))) {
      return tag
    }
    const scalar = tag as ScalarTag
    /**
     * Writes a number or a key without quotes as read, when its value has not changed.
     * @param item The scalar.
     * @param ctx The context of the writing.
     * @param onComment Called when a comment is written.
     * @param onChompKeep Called when a block scalar keeps its final line breaks.
     * @returns The text.
     */
    const stringify: NonNullable<ScalarTag['stringify']> = (item, ctx, onComment, onChompKeep) => {
      const { source, value } = item
      const kept = isNumber ? typeof source === 'string' && readsAs(source, value) : ctx.implicitKey && item.type === 'PLAIN' && source === value
      if (kept && typeof source === 'string') {
        return source
      }
      return scalar.stringify ? scalar.stringify(item, ctx, onComment, onChompKeep) : String(value)
    }
    return { ...scalar, stringify }
  })
}

/**
 * Options of every parse of the configuration: keys are read as the text written, so that a key such as `123`, `1e3`
 * or `null` names the same launcher in the file, the form and the runtime, and numbers and keys keep their text when
 * written.
 */
export const YAML_OPTIONS = { uniqueKeys: true, stringKeys: true, customTags: keepWrittenText } as const

/** Largest configuration file read. */
export const MAX_CONFIG_BYTES = 1024 * 1024

/** Most launchers a configuration holds. */
export const MAX_LAUNCHERS = 100

/**
 * Tells whether a value is a plain object.
 * @param value The value.
 * @returns True for an object that is not an array or null.
 */
function isRecord (value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Validates the ports of a launcher.
 * @param value The `ports` value.
 * @param at The path of the key.
 * @param problems Receives the problems found.
 * @returns The valid ports.
 */
function validatePorts (value: unknown, at: string, problems: ConfigProblem[]): LauncherPorts {
  if (value === undefined || value === null) {
    return {}
  }
  if (!isRecord(value)) {
    problems.push({ path: at, message: 'must be a map of ports: server, loadBalancer, dns' })
    return {}
  }
  const ports: LauncherPorts = {}
  for (const [key, port] of Object.entries(value)) {
    if (!Object.hasOwn(PORT_OPTIONS, key)) {
      problems.push({ path: `${at}.${key}`, message: 'unknown port: use server, loadBalancer or dns' })
    } else if (!Number.isInteger(port) || (port as number) < 1 || (port as number) > 65535) {
      problems.push({ path: `${at}.${key}`, message: 'must be a port number between 1 and 65535' })
    } else {
      ports[key as keyof LauncherPorts] = port as number
    }
  }
  return ports
}

/**
 * Validates the environment of a launcher.
 * @param value The `env` value.
 * @param at The path of the key.
 * @param problems Receives the problems found.
 * @returns The valid variables, numbers and booleans written as text.
 */
function validateEnv (value: unknown, at: string, problems: ConfigProblem[]): Record<string, string> {
  if (value === undefined || value === null) {
    return {}
  }
  if (!isRecord(value)) {
    problems.push({ path: at, message: 'must be a map of variable names to values' })
    return {}
  }
  const env: [string, string][] = []
  for (const [key, variable] of Object.entries(value)) {
    if (!ENV_NAME.test(key)) {
      problems.push({ path: `${at}.${key}`, message: 'is not a valid variable name (letters, digits and _, not starting with a digit)' })
    } else if ((typeof variable === 'string' && !variable.includes('\0')) || typeof variable === 'number' || typeof variable === 'boolean') {
      env.push([key, String(variable)])
    } else {
      problems.push({ path: `${at}.${key}`, message: 'must be a text, a number or a boolean' })
    }
  }
  return Object.fromEntries(env)
}

/**
 * Validates one launcher.
 * @param slug The key of the launcher.
 * @param value Its value.
 * @param problems Receives the problems found.
 * @returns The launcher, null when it cannot be used.
 */
function validateLauncher (slug: string, value: unknown, problems: ConfigProblem[]): LauncherConfig | null {
  const at = `launchers.${slug}`
  const before = problems.length
  if (!SLUG.test(slug)) {
    problems.push({ path: at, message: 'the key must be letters, digits, - and _, starting with a letter or digit, at most 64 characters' })
  }
  if (!isRecord(value)) {
    problems.push({ path: at, message: 'must be a map with at least folder and command, or type devtool and version' })
    return null
  }
  const { type, name, folder, command, version, configFolder, node, wsl } = value
  if (type !== undefined && type !== null && type !== 'command' && type !== 'devtool') {
    problems.push({ path: `${at}.type`, message: 'must be command, the default, or devtool' })
    return null
  }
  const kind = type === 'devtool' ? 'devtool' : 'command'
  for (const key of Object.keys(value)) {
    if (!LAUNCHER_KEYS[kind].has(key)) {
      problems.push({ path: `${at}.${key}`, message: UNKNOWN_KEY_MESSAGES[kind] })
    }
  }
  if (name !== undefined && name !== null && typeof name !== 'string') {
    problems.push({ path: `${at}.name`, message: 'must be a text' })
  }
  if (kind === 'command') {
    if (typeof folder !== 'string' || !folder.trim() || folder.includes('\0')) {
      problems.push({ path: `${at}.folder`, message: 'is required: the folder the command runs in' })
    }
    const validCommand = Array.isArray(command) && command.length > 0 && command.every(part => typeof part === 'string' && !part.includes('\0'))
    const program = validCommand ? (command[0] as string).trim() : ''
    if (!program || program.startsWith('-')) {
      problems.push({ path: `${at}.command`, message: 'is required: a list of texts, the program then its arguments, such as [pnpm, dev]; the program cannot start with -' })
    }
  } else {
    if (typeof version !== 'string' || !VERSION.test(version.trim())) {
      problems.push({ path: `${at}.version`, message: 'is required: a version of the devtool, such as 1.3.1' })
    }
    if (!isUserPath(typeof configFolder === 'string' ? configFolder.trim() : '')) {
      problems.push({ path: `${at}.configFolder`, message: `is required: the configuration folder of the devtool, absolute or starting with ~, such as ${DEFAULT_CONFIG_FOLDER}` })
    }
    const nodeText = typeof node === 'string' ? node.trim() : null
    const choice = nodeChoice(nodeText || null)
    if ((node !== undefined && node !== null && !nodeText) || (choice.kind === 'managed' && (choice.major < MIN_NODE_MAJOR || choice.major > 999)) || (choice.kind === 'path' && (choice.path === '~' || !isUserPath(choice.path)))) {
      problems.push({ path: `${at}.node`, message: `must be a long-term support line of Node.js installed by the application, ${MIN_NODE_MAJOR} or later, such as ${MIN_NODE_MAJOR}, or the path of a node program, absolute or starting with ~/` })
    }
  }
  if (wsl !== undefined && wsl !== null && (typeof wsl !== 'string' || !DISTRO.test(wsl))) {
    problems.push({ path: `${at}.wsl`, message: 'must be the name of a WSL distribution, such as Ubuntu' })
  }
  const ports = validatePorts(value.ports, `${at}.ports`, problems)
  const env = validateEnv(value.env, `${at}.env`, problems)
  if (problems.length > before) {
    return null
  }
  const base = {
    slug,
    name: typeof name === 'string' && name.trim() ? name.trim() : null,
    ports,
    env,
    wsl: typeof wsl === 'string' ? wsl : null
  }
  return kind === 'command'
    ? { ...base, type: 'command', folder: (folder as string).trim(), command: command as string[] }
    : { ...base, type: 'devtool', version: (version as string).trim(), configFolder: (configFolder as string).trim(), node: typeof node === 'string' ? node.trim() : null }
}

/**
 * Lists the entries of a map in a given order of its keys, the keys missing from the order last.
 * @param record The map.
 * @param order The keys, in order.
 * @returns The entries.
 */
export function inOrder<T> (record: Record<string, T>, order: readonly string[]): [string, T][] {
  const ranks = new Map(order.map((key, index) => [key, index]))
  /**
   * Gives the rank of a key.
   * @param key The key.
   * @returns Its index in the order, after every index when missing.
   */
  const rank = (key: string): number => ranks.get(key) ?? order.length
  return Object.entries(record).sort(([a], [b]) => rank(a) - rank(b))
}

/**
 * Parses the text of the configuration file. Keys are read as written; so are the scalars of launchers, their ports
 * apart, so that a value such as `1.10`, `007` or `0x1F` keeps its text.
 * @param text The text.
 * @returns The parse errors, else the value and the keys of the launchers in the order of the file.
 */
export function readConfigText (text: string): { errors: string[], value: unknown, order: string[] } {
  const document = parseDocument(text, YAML_OPTIONS)
  if (document.errors.length) {
    return { errors: document.errors.map(error => error.message), value: null, order: [] }
  }
  const order: string[] = []
  const launchers = document.get('launchers', true)
  for (const launcher of isMap(launchers) ? launchers.items : []) {
    order.push(String(isScalar(launcher.key) ? launcher.key.value : launcher.key))
    for (const field of isMap(launcher.value) ? launcher.value.items : []) {
      if (!isScalar(field.key) || field.key.value !== 'ports') {
        visit(isNode(field.value) ? field.value : null, {
          /**
           * Replaces a number, boolean or other non-text scalar by the text it is written with.
           * @param _ The key of the scalar in its parent.
           * @param node The scalar.
           */
          Scalar (_, node) {
            if (typeof node.value !== 'string' && node.value !== null && typeof node.source === 'string') {
              node.value = node.source
            }
          }
        })
      }
    }
  }
  try {
    return { errors: [], value: document.toJS({ maxAliasCount: 100 }), order }
  } catch (error) {
    return { errors: [error instanceof Error ? error.message : String(error)], value: null, order: [] }
  }
}

/**
 * Validates the content of the configuration file.
 * @param value The parsed YAML, null or undefined for an empty file.
 * @param order The keys of the launchers in the order of the file.
 * @returns The launchers that can be used and the problems of the others.
 */
export function validateConfig (value: unknown, order: readonly string[] = []): { launchers: LauncherConfig[], problems: ConfigProblem[] } {
  const problems: ConfigProblem[] = []
  const launchers: LauncherConfig[] = []
  if (value === undefined || value === null) {
    return { launchers, problems }
  }
  if (!isRecord(value)) {
    return { launchers, problems: [{ path: '', message: 'the file must be a map with a launchers key' }] }
  }
  for (const key of Object.keys(value)) {
    if (key !== 'launchers') {
      problems.push({ path: key, message: 'unknown key: the file has only launchers' })
    }
  }
  const entries = value.launchers
  if (entries === undefined || entries === null) {
    return { launchers, problems }
  }
  if (!isRecord(entries)) {
    problems.push({ path: 'launchers', message: 'must be a map of launchers by key' })
    return { launchers, problems }
  }
  const keys = new Set<string>()
  const all = inOrder(entries, order)
  if (all.length > MAX_LAUNCHERS) {
    problems.push({ path: 'launchers', message: `at most ${MAX_LAUNCHERS} launchers: the others are ignored` })
  }
  for (const [slug, entry] of all.slice(0, MAX_LAUNCHERS)) {
    if (keys.has(slug.toLowerCase())) {
      problems.push({ path: `launchers.${slug}`, message: 'another launcher has the same key up to case: their files would be the same' })
      continue
    }
    keys.add(slug.toLowerCase())
    const launcher = validateLauncher(slug, entry, problems)
    if (launcher) {
      launchers.push(launcher)
    }
  }
  return { launchers, problems }
}

/**
 * Parses and validates the text of the configuration file.
 * @param file The path of the file, for the result.
 * @param text Its text.
 * @returns The configuration: launchers that can be used and every problem found.
 */
export function parseConfig (file: string, text: string): LoadedConfig {
  const { errors, value, order } = readConfigText(text)
  if (errors.length) {
    return { file, text, editable: false, launchers: [], problems: errors.map(message => ({ path: '', message })) }
  }
  return { file, text, editable: true, ...validateConfig(value, order) }
}

/**
 * Reads the configuration file, never throwing: a missing file is an empty configuration.
 * @param file The path of the file.
 * @returns The configuration and its problems.
 */
export async function loadConfig (file: string): Promise<LoadedConfig> {
  try {
    const stat = await fs.stat(file)
    if (stat.size > MAX_CONFIG_BYTES) {
      return { file, text: '', editable: false, launchers: [], problems: [{ path: '', message: `the file is larger than ${MAX_CONFIG_BYTES} bytes` }] }
    }
    return parseConfig(file, await fs.readFile(file, 'utf8'))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return parseConfig(file, '')
    }
    return { file, text: '', editable: false, launchers: [], problems: [{ path: '', message: error instanceof Error ? error.message : String(error) }] }
  }
}

/**
 * Gives the options passing ports to a devtool.
 * @param ports The ports.
 * @returns The options and their values, in the order of `PORT_OPTIONS`.
 */
export function portArguments (ports: LauncherPorts): string[] {
  const args: string[] = []
  for (const [key, option] of Object.entries(PORT_OPTIONS) as [keyof LauncherPorts, string][]) {
    const port = ports[key]
    if (port !== undefined) {
      args.push(option, String(port))
    }
  }
  return args
}

/**
 * Gives the program and arguments a command launcher runs: its command, then its ports as options.
 * @param launcher The launcher.
 * @returns The arguments, the program first.
 */
export function launcherArguments (launcher: CommandLauncherConfig): string[] {
  return [...launcher.command, ...portArguments(launcher.ports)]
}
