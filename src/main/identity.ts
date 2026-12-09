import http from 'node:http'
import { type DevtoolAnswer, parseIdentity } from './instances'
import { originOf } from './policy'

/** Path under which a running devtool tells who it is. */
export const IDENTITY_PATH = '/devtool.json'

/** Path of the icon of a devtool. */
export const ICON_PATH = '/app-icon'

/** Longest wait for a devtool server to answer. */
export const PROBE_TIMEOUT_MS = 1500

/** Largest identity answer read from a devtool or an address of its interface. */
export const MAX_IDENTITY_BYTES = 64 * 1024

const MAX_ICON_BYTES = 1024 * 1024

/** An answer of a local server. */
interface LocalAnswer {
  status: number
  contentType: string
  body: Buffer
}

/**
 * Sends a GET request to a server listening on `127.0.0.1`, without any proxy.
 * @param port The port of the server.
 * @param urlPath The path requested.
 * @param timeoutMs Longest wait for the whole answer.
 * @param maxBytes Largest body accepted.
 * @returns The answer, null when the server does not answer in time, fails or sends too much.
 */
function getLocal (port: number, urlPath: string, timeoutMs: number, maxBytes: number): Promise<LocalAnswer | null> {
  return new Promise(resolve => {
    const request = http.get({ host: '127.0.0.1', port, path: urlPath, agent: false, headers: { accept: '*/*' } }, response => {
      const chunks: Buffer[] = []
      let size = 0
      response.on('data', (chunk: Buffer) => {
        size += chunk.length
        if (size > maxBytes) {
          finish(null)
          return
        }
        chunks.push(chunk)
      })
      response.on('end', () => finish({ status: response.statusCode ?? 0, contentType: String(response.headers['content-type'] ?? ''), body: Buffer.concat(chunks) }))
      response.on('error', () => finish(null))
    })
    const timer = setTimeout(() => finish(null), timeoutMs)
    request.on('error', () => finish(null))

    /**
     * Settles the request once.
     * @param answer The answer, null on failure.
     */
    function finish (answer: LocalAnswer | null): void {
      clearTimeout(timer)
      request.destroy()
      resolve(answer)
    }
  })
}

/**
 * Asks a devtool server who it is and where its interface is.
 * @param port The port of the server, on `127.0.0.1`.
 * @param timeoutMs Longest wait for the answer.
 * @returns The answer, null when the server does not answer in time or answers something else.
 */
export async function probeIdentity (port: number, timeoutMs: number = PROBE_TIMEOUT_MS): Promise<DevtoolAnswer | null> {
  const answer = await getLocal(port, IDENTITY_PATH, timeoutMs, MAX_IDENTITY_BYTES)
  return answer?.status === 200 ? parseIdentity(answer.body.toString('utf8')) : null
}

/** What an origin answered at the identity path: its status and, for a 200, its body. */
export interface IdentityAnswer {
  status: number
  body: string
}

/**
 * What an address of the interface tells about the devtool it serves: `same` when it serves the devtool of the server,
 * `other` when it answers another identity, something else than an identity, or no such path, `unknown` when its
 * answer proves nothing (no connection, a certificate refused, a redirect, a timeout, an error of a gateway or of a
 * devtool restarting), its page then loaded and telling why it fails, if it does.
 */
export type AddressCheck = 'same' | 'other' | 'unknown'

/** The status of a server that has no such path, which a devtool always has. */
const NOT_FOUND = 404

/**
 * Reads the body of a response as text, never holding more than a number of bytes of it.
 * @param response The response.
 * @param maxBytes Largest body read.
 * @returns The text, null when the body is larger, its reading then stopped.
 */
export async function readLimitedText (response: Response, maxBytes: number): Promise<string | null> {
  const reader = (response.body as ReadableStream<Uint8Array> | null)?.getReader()
  if (!reader) {
    return ''
  }
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) {
      return new TextDecoder().decode(Buffer.concat(chunks))
    }
    size += value.byteLength
    if (size > maxBytes) {
      await reader.cancel().catch(() => {})
      return null
    }
    chunks.push(value)
  }
}

/**
 * Confirms that an address of the interface serves the devtool of a server: both origins are asked their identity, the
 * same origin included, and must answer the same process.
 * @param requestIdentity Requests the identity path of an origin, null when no answer came.
 * @param server The address of the server of the devtool.
 * @param address The address of the interface.
 * @returns True only when both answered the identity of the same process.
 */
export async function confirmAddress (requestIdentity: (origin: string) => Promise<IdentityAnswer | null>, server: string, address: string): Promise<boolean> {
  const origins = [originOf(server), originOf(address)]
  if (origins.some(origin => origin === null)) {
    return false
  }
  const [expected, served] = (await Promise.all(origins.map(async origin => requestIdentity(origin!).catch(() => null))))
    .map(answer => answer?.status === 200 ? parseIdentity(answer.body) : null)
  return !!expected && !!served && served.pid === expected.pid && served.startedAt === expected.startedAt
}

/**
 * Tells whether an address of the interface serves the devtool of a server, from the identities their origins answer.
 * @param requestIdentity Requests the identity path of an origin, null when no answer came.
 * @param server The address of the server of the devtool.
 * @param address The address of the interface.
 * @returns What the address tells about the devtool it serves.
 */
export async function checkAddress (requestIdentity: (origin: string) => Promise<IdentityAnswer | null>, server: string, address: string): Promise<AddressCheck> {
  const serverOrigin = originOf(server)
  const addressOrigin = originOf(address)
  if (serverOrigin === null || addressOrigin === null) {
    return 'unknown'
  }
  if (addressOrigin === serverOrigin) {
    return 'same'
  }
  const [expected, answered] = await Promise.all([serverOrigin, addressOrigin].map(async origin => requestIdentity(origin).catch(() => null)))
  const identity = expected?.status === 200 ? parseIdentity(expected.body) : null
  if (!identity || !answered || (answered.status !== 200 && answered.status !== NOT_FOUND)) {
    return 'unknown'
  }
  const served = answered.status === 200 ? parseIdentity(answered.body) : null
  return served?.pid === identity.pid && served.startedAt === identity.startedAt ? 'same' : 'other'
}

/**
 * Fetches the icon of a devtool server.
 * @param port The port of the server, on `127.0.0.1`.
 * @param timeoutMs Longest wait for the answer.
 * @returns The icon as a data URL, null when the server has none or fails.
 */
export async function fetchIcon (port: number, timeoutMs: number = PROBE_TIMEOUT_MS): Promise<string | null> {
  const answer = await getLocal(port, ICON_PATH, timeoutMs, MAX_ICON_BYTES)
  const type = answer?.contentType.split(';')[0]?.trim().toLowerCase() ?? ''
  if (answer?.status !== 200 || !/^image\/[a-z0-9.+-]+$/.test(type) || !answer.body.length) {
    return null
  }
  return `data:${type};base64,${answer.body.toString('base64')}`
}
