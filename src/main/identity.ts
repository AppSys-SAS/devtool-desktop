import http from 'node:http'
import { type DevtoolAnswer, parseIdentity } from './instances'

/** Path under which a running devtool tells who it is. */
export const IDENTITY_PATH = '/devtool.json'

/** Path of the icon of a devtool. */
export const ICON_PATH = '/app-icon'

/** Longest wait for a devtool server to answer. */
export const PROBE_TIMEOUT_MS = 1500

const MAX_IDENTITY_BYTES = 64 * 1024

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
