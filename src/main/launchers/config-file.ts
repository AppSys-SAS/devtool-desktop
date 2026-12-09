import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { type Document, type Node, isAlias, isCollection, isMap, isNode, isScalar, isSeq, parseDocument } from 'yaml'
import type { ConfigProblem, LauncherDraft, LauncherPorts, LauncherType, SaveResult } from '../../shared/api'
import { type LoadedConfig, MAX_CONFIG_BYTES, MAX_LAUNCHERS, PORT_OPTIONS, SLUG, YAML_OPTIONS, inOrder, parseConfig, readConfigText } from './config'

/** Keys of a launcher the settings form edits; any other key of a launcher it saves is removed. */
const FORM_KEYS = ['type', 'name', 'folder', 'command', 'version', 'configFolder', 'node', 'ports', 'env', 'wsl'] as const

/** Keys of a launcher whose text is read and written without its surrounding spaces. */
const TRIMMED_KEYS = new Set(['name', 'folder', 'version', 'configFolder', 'node'])

/** Types of launcher, the first being the one of a launcher without type. */
const TYPES: readonly LauncherType[] = ['command', 'devtool']

/** Keys of the form that only one type of launcher has. */
const TYPE_KEYS: Record<LauncherType, readonly string[]> = { command: ['folder', 'command'], devtool: ['version', 'configFolder', 'node'] }

/**
 * Tells whether a key is one the form writes for a type of launcher, so that a key of the other type is removed even
 * when it holds nothing.
 * @param type The type of the launcher.
 * @param key The key.
 * @returns True for a key of the form that the other type does not own.
 */
function isFormKey (type: LauncherType, key: string): boolean {
  return (FORM_KEYS as readonly string[]).includes(key) && !TYPES.some(other => other !== type && TYPE_KEYS[other].includes(key))
}

/**
 * Tells whether a value is a plain object.
 * @param value The value.
 * @returns True for an object that is not an array or null.
 */
function isRecord (value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Reads a port as the form shows it.
 * @param value The value of the file.
 * @returns The port, null for a value the form cannot show as a port.
 */
function portOf (value: unknown): number | null {
  if (Number.isInteger(value)) {
    return value as number
  }
  return typeof value === 'string' && /^[0-9]{1,5}$/.test(value) ? Number(value) : null
}

/**
 * Turns a launcher of the file into what the form edits, keeping what can be kept of a wrong value.
 * @param slug The key of the launcher.
 * @param value Its value in the file.
 * @returns The draft.
 */
export function draftOf (slug: string, value: unknown): LauncherDraft {
  const entry = isRecord(value) ? value : {}
  /**
   * Reads a text field, numbers written as text.
   * @param field The value of the field.
   * @returns The text, empty for any other value.
   */
  const text = (field: unknown): string => typeof field === 'string' || typeof field === 'number' ? String(field) : ''
  const ports: LauncherPorts = {}
  if (isRecord(entry.ports)) {
    for (const key of Object.keys(PORT_OPTIONS) as (keyof LauncherPorts)[]) {
      const port = portOf(entry.ports[key])
      if (port !== null) {
        ports[key] = port
      }
    }
  }
  return {
    slug,
    type: entry.type === 'devtool' ? 'devtool' : 'command',
    name: text(entry.name),
    folder: text(entry.folder),
    command: Array.isArray(entry.command) ? entry.command.map(text) : [],
    version: text(entry.version),
    configFolder: text(entry.configFolder),
    node: text(entry.node),
    ports,
    env: isRecord(entry.env) ? Object.entries(entry.env).map(([key, variable]) => ({ key, value: typeof variable === 'boolean' ? String(variable) : text(variable) })) : [],
    wsl: text(entry.wsl)
  }
}

/**
 * Lists the launchers of a configuration file as the form edits them, valid or not.
 * @param config The configuration, read.
 * @returns The drafts, in the order of the file.
 */
export function draftsOf (config: LoadedConfig): LauncherDraft[] {
  if (!config.editable) {
    return []
  }
  const { value, order } = readConfigText(config.text)
  const launchers = isRecord(value) && isRecord(value.launchers) ? value.launchers : {}
  return inOrder(launchers, order).map(([slug, entry]) => draftOf(slug, entry))
}

/**
 * Checks that a value received from the window is a list of drafts.
 * @param value The value.
 * @returns The drafts, null when the value has another shape.
 */
export function asDrafts (value: unknown): LauncherDraft[] | null {
  if (!Array.isArray(value)) {
    return null
  }
  /**
   * Tells whether a field is a text.
   * @param field The field.
   * @returns True for a string.
   */
  const isText = (field: unknown): field is string => typeof field === 'string'
  /**
   * Tells whether a field can be a port.
   * @param field The field.
   * @returns True for a number, or nothing.
   */
  const isPort = (field: unknown): boolean => field === undefined || field === null || typeof field === 'number'
  /**
   * Tells whether a value has the shape of a draft.
   * @param draft The value.
   * @returns True for a draft.
   */
  const isDraft = (draft: unknown): boolean => {
    if (!isRecord(draft) || ![draft.slug, draft.name, draft.folder, draft.version, draft.configFolder, draft.node, draft.wsl].every(isText) || !TYPES.includes(draft.type as LauncherType)) {
      return false
    }
    const command = Array.isArray(draft.command) && draft.command.every(isText)
    const ports = isRecord(draft.ports) && Object.entries(draft.ports).every(([key, port]) => Object.hasOwn(PORT_OPTIONS, key) && isPort(port))
    const env = Array.isArray(draft.env) && draft.env.every(entry => isRecord(entry) && isText(entry.key) && isText(entry.value))
    return command && ports && env
  }
  return value.every(isDraft) ? value as LauncherDraft[] : null
}

/**
 * Gives the value a draft writes for a launcher, without the empty fields nor those of the other type; the type is
 * written for a devtool launcher only, a launcher without type running a command, and a major version of Node.js as a
 * number.
 * @param draft The draft.
 * @returns The launcher as written in the file.
 */
export function valueOf (draft: LauncherDraft): Record<string, unknown> {
  const value: Record<string, unknown> = {}
  if (draft.type === 'devtool') {
    value.type = 'devtool'
  }
  if (draft.name.trim()) {
    value.name = draft.name.trim()
  }
  if (draft.type === 'devtool') {
    value.version = draft.version.trim()
    value.configFolder = draft.configFolder.trim()
    const node = draft.node.trim()
    if (node) {
      value.node = /^[0-9]{1,3}$/.test(node) ? Number(node) : node
    }
  } else {
    value.folder = draft.folder.trim()
    value.command = draft.command
  }
  const ports = Object.fromEntries(Object.entries(draft.ports).filter(([, port]) => port !== undefined && port !== null))
  if (Object.keys(ports).length) {
    value.ports = ports
  }
  if (draft.env.length) {
    value.env = Object.fromEntries(draft.env.map(({ key, value: variable }) => [key, variable]))
  }
  if (draft.wsl.trim()) {
    value.wsl = draft.wsl
  }
  return value
}

/**
 * Gives the node an alias of the document stands for.
 * @param document The document.
 * @param node The node, an alias or not.
 * @returns The node it stands for, the node itself when it is not an alias.
 */
function resolved (document: Document, node: unknown): unknown {
  return isAlias(node) ? node.resolve(document) : node
}

/**
 * Gives the value of a node of the document as the form reads it: aliases resolved, scalars that are not texts as the
 * text they are written with.
 * @param document The document.
 * @param node The node.
 * @returns The value.
 */
function writtenValue (document: Document, node: unknown): unknown {
  const target = resolved(document, node)
  if (isScalar(target)) {
    return typeof target.value === 'string' || target.value === null || typeof target.source !== 'string' ? target.value : target.source
  }
  if (isSeq(target)) {
    return target.items.map(item => writtenValue(document, item))
  }
  if (isMap(target)) {
    return Object.fromEntries(target.items.map(item => [String(isScalar(item.key) ? item.key.value : item.key), writtenValue(document, item.value)]))
  }
  return target
}

/**
 * Tells whether a node of the document already holds what the form writes: a text of the form equals a scalar of the
 * file written with the same text, so that a number or a boolean of the file is kept, and the empty text the form
 * shows for a null equals that null; other values must be equal.
 * @param document The document.
 * @param node The node of the file.
 * @param next The value of the form.
 * @returns True when the file needs no change.
 */
function sameValue (document: Document, node: unknown, next: unknown): boolean {
  const target = resolved(document, node)
  if (isAlias(node) && target === undefined) {
    return false
  }
  if (isScalar(target) && typeof next === 'number') {
    return target.value === next
  }
  const current = writtenValue(document, target)
  if (typeof next === 'string' && (current === null || current === undefined)) {
    return next === ''
  }
  if (typeof next === 'string' && (typeof current === 'string' || typeof current === 'number' || typeof current === 'boolean' || typeof current === 'bigint')) {
    return String(current) === next
  }
  if (Array.isArray(next) && Array.isArray(current)) {
    return next.length === current.length && next.every((item, index) => sameValue(document, isSeq(target) ? target.items[index] : null, item))
  }
  if (isRecord(next) && isMap(target)) {
    return target.items.length === Object.keys(next).length && target.items.every(pair => {
      const key = String(isScalar(pair.key) ? pair.key.value : pair.key)
      return Object.hasOwn(next, key) && sameValue(document, pair.value, next[key])
    })
  }
  return JSON.stringify(current) === JSON.stringify(next)
}

/**
 * Tells whether a key of a launcher is empty in the document, as the form shows a key it leaves empty: null, an empty
 * list or map, or for the name, which reads blank text as none, blank text.
 * @param document The document.
 * @param key The key of the launcher.
 * @param node The node.
 * @returns True when the node is empty.
 */
function isEmptyNode (document: Document, key: string | undefined, node: unknown): boolean {
  const target = resolved(document, node)
  if (isScalar(target)) {
    return target.value === null || (key === 'name' && typeof target.value === 'string' && !target.value.trim())
  }
  return isCollection(target) && target.items.length === 0
}

/**
 * Tells whether a key of a launcher of the document already holds what the form writes, the texts read without their
 * surrounding spaces compared without them and with the text of a number of the form, and a type written as the one of
 * a launcher without type equal to none.
 * @param document The document.
 * @param key The key of the launcher.
 * @param node The node of the file.
 * @param next The value of the form, undefined when the form leaves it empty.
 * @returns True when the file needs no change.
 */
function sameField (document: Document, key: string, node: unknown, next: unknown): boolean {
  const current = writtenValue(document, node)
  if (TRIMMED_KEYS.has(key) && typeof current === 'string' && current.trim() === (typeof next === 'number' ? String(next) : next)) {
    return true
  }
  if (key === 'type' && next === undefined && current === TYPES[0]) {
    return true
  }
  return next !== undefined && sameValue(document, node, next)
}

/**
 * Creates the node replacing another, with the comments and the flow style of the one it replaces.
 * @param document The document.
 * @param current The node replaced.
 * @param value The new value.
 * @returns The node.
 */
function replacement (document: Document, current: unknown, value: unknown): Node {
  const node = document.createNode(value)
  if (isNode(current)) {
    node.comment = current.comment
    node.commentBefore = current.commentBefore
    node.spaceBefore = current.spaceBefore
  }
  if (isCollection(current) && isCollection(node)) {
    node.flow = current.flow
  }
  return node
}

/** Largest list, items of the file times values of the form, whose kept items are found by a longest common subsequence. */
const MAX_LIST_MATCH = 250_000

/**
 * Gives the items of a list once changed to new values, keeping the nodes of the longest run of values found again in
 * order, with their comments and text, and creating nodes for the others. A list too long for that keeps the nodes
 * of values equal at the same place.
 * @param document The document.
 * @param items The nodes of the list.
 * @param values The new values.
 * @returns The nodes of the new list.
 */
function mergedItems (document: Document, items: readonly unknown[], values: readonly unknown[]): unknown[] {
  if (items.length * values.length > MAX_LIST_MATCH) {
    return values.map((value, index) => index < items.length && sameValue(document, items[index], value) ? items[index] : document.createNode(value))
  }
  const same = items.map(item => values.map(value => sameValue(document, item, value)))
  const lengths = Array.from({ length: items.length + 1 }, () => new Array<number>(values.length + 1).fill(0))
  for (let row = items.length - 1; row >= 0; row--) {
    for (let column = values.length - 1; column >= 0; column--) {
      lengths[row]![column] = same[row]![column] ? lengths[row + 1]![column + 1]! + 1 : Math.max(lengths[row + 1]![column]!, lengths[row]![column + 1]!)
    }
  }
  const merged: unknown[] = []
  let row = 0
  for (let column = 0; column < values.length; column++) {
    while (row < items.length && !same[row]![column] && lengths[row + 1]![column]! >= lengths[row]![column]!) {
      row++
    }
    if (row < items.length && same[row]![column] && lengths[row]![column] === lengths[row + 1]![column + 1]! + 1) {
      merged.push(items[row])
      row++
    } else {
      merged.push(document.createNode(values[column]))
    }
  }
  return merged
}

/**
 * Sets a key of a map of the document, keeping the node, and its comments, when the value does not change. A list
 * that changes keeps the nodes of its unchanged items; a key the form leaves empty that is empty in the file stays as
 * written.
 * @param document The document.
 * @param keyPath The path of the key.
 * @param value The value, undefined to remove the key.
 */
function setKey (document: Document, keyPath: string[], value: unknown): void {
  const current: unknown = document.getIn(keyPath, true)
  if (value === undefined) {
    if (document.hasIn(keyPath) && !isEmptyNode(document, keyPath.at(-1), current)) {
      document.deleteIn(keyPath)
    }
    return
  }
  if (document.hasIn(keyPath) && sameValue(document, current, value)) {
    return
  }
  if (isSeq(current) && Array.isArray(value)) {
    current.items = mergedItems(document, current.items, value)
    return
  }
  document.setIn(keyPath, replacement(document, current, value))
}

/**
 * Sets a map of the document key by key, so that the comments of the keys kept stay.
 * @param document The document.
 * @param keyPath The path of the map.
 * @param value The entries, undefined to remove the map.
 */
function setMap (document: Document, keyPath: string[], value: Record<string, unknown> | undefined): void {
  if (value === undefined || !isMap(document.getIn(keyPath))) {
    setKey(document, keyPath, value)
    return
  }
  const current = document.getIn(keyPath) as { items: { key: unknown }[] }
  for (const item of [...current.items]) {
    const key = String((item.key as { value?: unknown } | null)?.value ?? item.key)
    if (!Object.hasOwn(value, key)) {
      document.deleteIn([...keyPath, key])
    }
  }
  for (const [key, entry] of Object.entries(value)) {
    setKey(document, [...keyPath, key], entry)
  }
}

/**
 * Tells why the launchers of the form cannot be written into a document without replacing content of another shape:
 * the document must be empty or a map, its launchers missing, empty or a map.
 * @param document The document.
 * @returns The problem, null when the document can take the launchers.
 */
function shapeProblem (document: Document): ConfigProblem | null {
  if (document.contents === null || (isScalar(document.contents) && document.contents.value === null)) {
    return null
  }
  if (!isMap(document.contents)) {
    return { path: '', message: 'the file must be a map with a launchers key: fix it first' }
  }
  const launchers = document.get('launchers', true)
  if (launchers === undefined || isMap(launchers) || (isScalar(launchers) && launchers.value === null)) {
    return null
  }
  return { path: 'launchers', message: 'must be a map of launchers by key: fix the file first' }
}

/**
 * Lists the keys of the launchers of the form that hold, in the document, a value the form cannot show and would
 * therefore replace: a type it does not know, a list or map instead of a text, a text instead of the list of the
 * command or the map of the ports or variables, or a list or map inside them.
 * @param document The document.
 * @param drafts The launchers of the form.
 * @returns The problems found.
 */
function hiddenValueProblems (document: Document, drafts: readonly LauncherDraft[]): ConfigProblem[] {
  const problems: ConfigProblem[] = []
  /**
   * Tells whether a node is a scalar, which the form shows as a text, a null as an empty one.
   * @param node The node.
   * @returns True for a scalar.
   */
  const isValue = (node: unknown): boolean => isScalar(resolved(document, node))
  /**
   * Tells whether a node is a port the form shows: an integer, written as a number or a text.
   * @param node The node.
   * @returns True when the form shows it.
   */
  const isPort = (node: unknown): boolean => isScalar(node) && portOf(node.value) !== null
  for (const { slug } of drafts) {
    const launcher = resolved(document, document.getIn(['launchers', slug], true))
    if (!isMap(launcher)) {
      continue
    }
    for (const item of launcher.items) {
      const key = String(isScalar(item.key) ? item.key.value : item.key)
      const value = resolved(document, item.value)
      if (value === null || (isScalar(value) && value.value === null)) {
        continue
      }
      let shown = true
      if (key === 'type') {
        shown = isScalar(value) && TYPES.includes(value.value as LauncherType)
      } else if (key === 'command') {
        shown = isSeq(value) && value.items.every(isValue)
      } else if (key === 'ports') {
        shown = isMap(value) && value.items.every(pair => Object.hasOwn(PORT_OPTIONS, String(isScalar(pair.key) ? pair.key.value : pair.key)) && isPort(resolved(document, pair.value)))
      } else if (key === 'env') {
        shown = isMap(value) && value.items.every(pair => isValue(pair.value))
      } else if ((FORM_KEYS as readonly string[]).includes(key)) {
        shown = isScalar(value)
      }
      if (!shown) {
        problems.push({ path: `launchers.${slug}.${key}`, message: 'holds a value the settings cannot show: fix it in the file first' })
      }
    }
  }
  return problems
}

/**
 * Applies the launchers of the form to a document: launchers missing from the form are removed, the others are
 * written key by key, keeping comments and the rest of the file.
 * @param document The document.
 * @param drafts The launchers of the form.
 */
function applyDrafts (document: Document, drafts: readonly LauncherDraft[]): void {
  if (!isMap(document.contents)) {
    document.contents = document.createNode({})
  }
  if (!isMap(document.getIn(['launchers']))) {
    document.setIn(['launchers'], document.createNode({}))
  }
  const slugs = new Set(drafts.map(draft => draft.slug))
  const launchers = document.getIn(['launchers']) as { items: { key: unknown }[] }
  for (const item of [...launchers.items]) {
    const slug = String((item.key as { value?: unknown } | null)?.value ?? item.key)
    if (!slugs.has(slug)) {
      document.deleteIn(['launchers', slug])
    }
  }
  for (const draft of drafts) {
    const keyPath = ['launchers', draft.slug]
    const value = valueOf(draft)
    const node: unknown = document.getIn(keyPath, true)
    const target = resolved(document, node)
    if (isAlias(node) && isMap(target)) {
      const keys = target.items.map(pair => String(isScalar(pair.key) ? pair.key.value : pair.key))
      const unchanged = Object.keys(value).every(key => keys.includes(key)) && target.items.every((pair, index) => {
        const key = keys[index]!
        return isFormKey(draft.type, key) && (sameField(document, key, pair.value, value[key]) || (!Object.hasOwn(value, key) && isEmptyNode(document, key, pair.value)))
      })
      if (unchanged) {
        continue
      }
    }
    if (!isMap(node)) {
      document.setIn(keyPath, document.createNode(value))
      continue
    }
    const launcher = document.getIn(keyPath) as { items: { key: unknown }[] }
    const written: string[] = []
    for (const item of [...launcher.items]) {
      const key = String((item.key as { value?: unknown } | null)?.value ?? item.key)
      if (isFormKey(draft.type, key)) {
        written.push(key)
      } else {
        document.deleteIn([...keyPath, key])
      }
    }
    for (const key of [...written, ...FORM_KEYS.filter(formKey => !written.includes(formKey) && isFormKey(draft.type, formKey))]) {
      if (key === 'ports' || key === 'env') {
        setMap(document, [...keyPath, key], value[key] as Record<string, unknown> | undefined)
        continue
      }
      if (!sameField(document, key, document.getIn([...keyPath, key], true), value[key])) {
        setKey(document, [...keyPath, key], value[key])
      }
    }
  }
}

/**
 * Checks the drafts for what the YAML cannot tell: keys of launchers and names of variables.
 * @param drafts The launchers of the form.
 * @returns The problems found.
 */
function draftProblems (drafts: readonly LauncherDraft[]): ConfigProblem[] {
  const problems: ConfigProblem[] = []
  const seen = new Set<string>()
  for (const draft of drafts) {
    if (!SLUG.test(draft.slug)) {
      problems.push({ path: `launchers.${draft.slug}`, message: 'the key must be letters, digits, - and _, starting with a letter or digit, at most 64 characters' })
    } else if (seen.has(draft.slug)) {
      problems.push({ path: `launchers.${draft.slug}`, message: 'two launchers have this key' })
    }
    seen.add(draft.slug)
    const names = new Set<string>()
    for (const { key } of draft.env) {
      if (names.has(key)) {
        problems.push({ path: `launchers.${draft.slug}.env.${key}`, message: 'the variable is set twice' })
      }
      names.add(key)
    }
  }
  return problems
}

/** Problem of a configuration file changed since the form read it. */
const CHANGED_PROBLEM: ConfigProblem = { path: '', message: 'the file changed since the settings read it: reload them, then make your changes again' }

/** Content of a new configuration file. */
const CONFIG_TEMPLATE = `# Devtools that Devtool Desktop can start and stop.
#
# launchers:
#   acme:
#     name: Acme Devtool
#     folder: ~/projects/acme
#     command: [pnpm, dev]
#   devtool:
#     type: devtool
#     version: 1.3.1
#     configFolder: ~/.config/appsys/devtool
#     node: 24
launchers: {}
`

/**
 * Creates the configuration file with a commented example when it does not exist.
 * @param file The configuration file.
 * @returns Resolves once the file exists.
 */
export async function ensureConfigFile (file: string): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(file, CONFIG_TEMPLATE, { flag: 'wx', mode: 0o600 }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'EEXIST') {
      throw error
    }
  })
}

/**
 * Identifies a content of the configuration file.
 * @param text The content, empty for a missing file.
 * @returns A hash of the content.
 */
export function contentStamp (text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

/**
 * Writes the launchers of the form into the configuration file, keeping its comments, other content and permissions
 * (a new file is readable by its owner only); a file that is a symbolic link stays one, its target being written.
 * Nothing is written when the file changed since the form read it, when it does not parse, when the form would replace
 * a value it cannot show, or when the result is not a valid configuration. Values the form does not change are
 * written back as written, with the line breaks and byte order mark of the file.
 * @param file The configuration file.
 * @param drafts The launchers of the form.
 * @param stamp The stamp of the content the form was read from.
 * @returns Whether the file was written, and the problems that prevented it.
 */
export async function saveLaunchers (file: string, drafts: readonly LauncherDraft[], stamp: string): Promise<SaveResult> {
  if (drafts.length > MAX_LAUNCHERS) {
    return { saved: false, problems: [{ path: 'launchers', message: `at most ${MAX_LAUNCHERS} launchers` }] }
  }
  const early = draftProblems(drafts)
  if (early.length) {
    return { saved: false, problems: early }
  }
  try {
    const bytes = await fs.readFile(file).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') {
        return Buffer.alloc(0)
      }
      throw error
    })
    let text: string
    try {
      text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
    } catch {
      return { saved: false, problems: [{ path: '', message: 'the file is not valid UTF-8: save it as UTF-8 first' }] }
    }
    if (contentStamp(text) !== stamp) {
      return { saved: false, problems: [CHANGED_PROBLEM] }
    }
    if (Buffer.byteLength(text) > MAX_CONFIG_BYTES) {
      return { saved: false, problems: [{ path: '', message: `the file is larger than ${MAX_CONFIG_BYTES} bytes: fix it first` }] }
    }
    const document = parseDocument(text, YAML_OPTIONS)
    if (document.errors.length) {
      return { saved: false, problems: document.errors.map(error => ({ path: '', message: `${error.message} Fix the file first.` })) }
    }
    const shape = shapeProblem(document)
    const hidden = shape ? [shape] : hiddenValueProblems(document, drafts)
    if (hidden.length) {
      return { saved: false, problems: hidden }
    }
    applyDrafts(document, drafts)
    const lineBreak = text.includes('\r\n') ? '\r\n' : '\n'
    let output: string
    try {
      output = document.toString({ lineWidth: 0, flowCollectionPadding: false })
    } catch (error) {
      return { saved: false, problems: [{ path: '', message: `${error instanceof Error ? error.message : String(error)}: a YAML alias of the file stands for a value the settings change, edit it in the file` }] }
    }
    const written = `${text.startsWith('﻿') ? '﻿' : ''}${output.replaceAll('\n', lineBreak)}`
    const { problems } = parseConfig(file, written)
    if (problems.length) {
      return { saved: false, problems }
    }
    await fs.mkdir(path.dirname(file), { recursive: true })
    const target = await fs.realpath(file).catch(() => file)
    const mode = await fs.stat(target).then(stat => stat.mode & 0o777, () => 0o600)
    const temporary = `${target}.tmp`
    await fs.rm(temporary, { force: true })
    try {
      await fs.writeFile(temporary, written, { mode, flag: 'wx' })
      await fs.chmod(temporary, mode)
      if (contentStamp(await fs.readFile(target, 'utf8').catch(() => '')) !== stamp) {
        await fs.rm(temporary, { force: true })
        return { saved: false, problems: [CHANGED_PROBLEM] }
      }
      await fs.rename(temporary, target)
    } catch (error) {
      await fs.rm(temporary, { force: true }).catch(() => {})
      throw error
    }
    return { saved: true, problems: [] }
  } catch (error) {
    return { saved: false, problems: [{ path: '', message: error instanceof Error ? error.message : String(error) }] }
  }
}
