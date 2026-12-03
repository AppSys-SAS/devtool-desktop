/** Version of the format of the instance files and identities this application reads. */
export const INSTANCE_FORMAT = 1

/** Name of an instance file: the pid of the devtool. */
export const INSTANCE_FILE = /^([0-9]+)\.json$/

/** Who a running devtool is, as its server tells. */
export interface DevtoolIdentity {
  pid: number
  name: string
  displayName: string
  version: string
  /** When the server started, ISO 8601: with the pid, it tells a devtool from a later one reusing its pid. */
  startedAt: string
}

/** What a devtool server answers: its identity and the addresses of its interface, as of the request. */
export interface DevtoolAnswer extends DevtoolIdentity {
  /** Address opening the interface: the public address of the devtool's host, or the same as `localUrl`. */
  uiUrl: string
  /** Address of the interface on this machine, without the load balancer. */
  localUrl: string
}

/** A running devtool, as listed in its instance file. */
export interface DevtoolInstance extends DevtoolAnswer {
  /** Port of the server, on `127.0.0.1`. */
  serverPort: number
}

/**
 * Tells whether a server answered the identity of an instance file: the same process, started at the same time.
 * @param identity The identity answered, null when the server did not answer one.
 * @param instance The instance file.
 * @returns True when the instance file describes the devtool answering.
 */
export function isSameDevtool (identity: DevtoolIdentity | null, instance: DevtoolInstance): boolean {
  return identity !== null && identity.pid === instance.pid && identity.startedAt === instance.startedAt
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
 * Reads the identity fields of a parsed document.
 * @param value The parsed JSON.
 * @returns The identity, null when the format is not supported or a field is missing or wrong.
 */
function identityOf (value: unknown): DevtoolIdentity | null {
  if (!isRecord(value) || value.format !== INSTANCE_FORMAT) {
    return null
  }
  const { pid, name, displayName, version, startedAt } = value
  if (!Number.isSafeInteger(pid) || (pid as number) <= 1 || typeof name !== 'string' || !name || typeof displayName !== 'string' || typeof version !== 'string' || typeof startedAt !== 'string' || !startedAt) {
    return null
  }
  return { pid: pid as number, name, displayName: displayName || name, version, startedAt }
}

/**
 * Parses JSON, returning undefined instead of throwing.
 * @param text The text.
 * @returns The value, undefined when the text is not JSON.
 */
function parseJson (text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

/**
 * Tells whether a text is an http or https URL.
 * @param text The text.
 * @returns True for a URL that a window can open.
 */
function isHttpUrl (text: string): boolean {
  try {
    const url = new URL(text)
    return url.protocol === 'http:' || url.protocol === 'https:'
  } catch {
    return false
  }
}

/**
 * Reads the identity and the interface addresses of a parsed document.
 * @param value The parsed JSON.
 * @returns The answer, null when the format is not supported or a field is missing or wrong.
 */
function answerOf (value: unknown): DevtoolAnswer | null {
  const identity = identityOf(value)
  if (!identity || !isRecord(value)) {
    return null
  }
  const { uiUrl, localUrl } = value
  if (typeof uiUrl !== 'string' || !isHttpUrl(uiUrl) || typeof localUrl !== 'string' || !isHttpUrl(localUrl)) {
    return null
  }
  return { ...identity, uiUrl, localUrl }
}

/**
 * Parses the answer of a devtool server: its identity and its interface addresses.
 * @param text The body of the answer.
 * @returns The answer, null when it is malformed or of another format.
 */
export function parseIdentity (text: string): DevtoolAnswer | null {
  return answerOf(parseJson(text))
}

/**
 * Parses the content of an instance file.
 * @param text The content: one line of JSON.
 * @returns The instance, null when it is malformed or of another format.
 */
export function parseInstance (text: string): DevtoolInstance | null {
  const value = parseJson(text.trim())
  const answer = answerOf(value)
  if (!answer || !isRecord(value)) {
    return null
  }
  const { serverPort } = value
  if (!Number.isInteger(serverPort) || (serverPort as number) < 1 || (serverPort as number) > 65535) {
    return null
  }
  return { ...answer, serverPort: serverPort as number }
}
