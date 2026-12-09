import { describe, expect, it } from 'vitest'
import { checkAddress, confirmAddress, type IdentityAnswer, readLimitedText } from '../../src/main/identity'

const SERVER = 'http://127.0.0.1:6730'
const ADDRESS = 'https://devtool.example.dev/'
const IDENTITY = { format: 1, pid: 48213, name: 'acme-devtool', displayName: 'Acme Devtool', version: '1.2.0', startedAt: '2026-12-03T09:12:44.031Z', uiUrl: ADDRESS, localUrl: SERVER }

/**
 * Builds the requests of a server answering its identity and of an address answering as given.
 * @param address What the address answers, null when it gives no answer.
 * @param server What the server answers, its identity by default.
 * @returns The request function, and the origins it was asked.
 */
function answering (address: IdentityAnswer | null, server: IdentityAnswer | null = { status: 200, body: JSON.stringify(IDENTITY) }): { request: (origin: string) => Promise<IdentityAnswer | null>, asked: string[] } {
  const asked: string[] = []
  return {
    asked,
    request: async origin => {
      asked.push(origin)
      return origin === new URL(SERVER).origin ? server : address
    }
  }
}

describe('checkAddress', () => {
  it('tells that an address serving the identity of the server serves its devtool', async () => {
    const { request } = answering({ status: 200, body: JSON.stringify(IDENTITY) })
    expect(await checkAddress(request, SERVER, ADDRESS)).toBe('same')
  })

  it('takes an address of the origin of the server as serving its devtool without asking', async () => {
    const { request, asked } = answering(null)
    expect(await checkAddress(request, SERVER, `${SERVER}/environment`)).toBe('same')
    expect(asked).toEqual([])
  })

  it.each([
    ['another process', { status: 200, body: JSON.stringify({ ...IDENTITY, pid: 51000 }) }],
    ['the same pid started again', { status: 200, body: JSON.stringify({ ...IDENTITY, startedAt: '2026-12-03T10:00:00.000Z' }) }],
    ['a page instead of an identity', { status: 200, body: '<!doctype html><html></html>' }],
    ['no such path', { status: 404, body: '' }]
  ])('tells that an address answering %s serves another devtool', async (_case, answer) => {
    const { request } = answering(answer)
    expect(await checkAddress(request, SERVER, ADDRESS)).toBe('other')
  })

  it.each([
    ['no answer', null],
    ['a redirect followed by no one', { status: 0, body: '' }],
    ['a redirect', { status: 302, body: '' }],
    ['an error of a gateway while the devtool restarts', { status: 502, body: '' }],
    ['a devtool not ready yet', { status: 503, body: '' }],
    ['a gateway asking to sign in', { status: 401, body: '' }],
    ['a gateway refusing', { status: 403, body: '' }]
  ])('cannot tell for an address giving %s, its page then telling why', async (_case, answer) => {
    const { request } = answering(answer)
    expect(await checkAddress(request, SERVER, ADDRESS)).toBe('unknown')
  })

  it('cannot tell when the server itself does not answer its identity', async () => {
    const { request } = answering({ status: 200, body: JSON.stringify({ ...IDENTITY, pid: 51000 }) }, null)
    expect(await checkAddress(request, SERVER, ADDRESS)).toBe('unknown')
  })

  it('cannot tell when a request fails instead of answering', async () => {
    expect(await checkAddress(async () => {
      throw new Error('network down')
    }, SERVER, ADDRESS)).toBe('unknown')
  })

  it('asks the identity path of the origins of the server and of the address, never their paths', async () => {
    const { request, asked } = answering({ status: 200, body: JSON.stringify(IDENTITY) })
    await checkAddress(request, `${SERVER}/some/path`, 'https://devtool.example.dev/app/')
    expect(asked.sort()).toEqual(['http://127.0.0.1:6730', 'https://devtool.example.dev'])
  })
})

describe('confirmAddress', () => {
  it('confirms an address only when it answers the identity of the server, asking it even on the origin of the server', async () => {
    const same = answering({ status: 200, body: JSON.stringify(IDENTITY) })
    expect(await confirmAddress(same.request, SERVER, ADDRESS)).toBe(true)
    expect(same.asked.sort()).toEqual(['http://127.0.0.1:6730', 'https://devtool.example.dev'])

    const onServer = answering(null, null)
    expect(await confirmAddress(onServer.request, SERVER, `${SERVER}/ui`)).toBe(false)
    expect(onServer.asked).toEqual(['http://127.0.0.1:6730', 'http://127.0.0.1:6730'])

    expect(await confirmAddress(answering(null).request, SERVER, ADDRESS)).toBe(false)
    expect(await confirmAddress(answering({ status: 503, body: '' }).request, SERVER, ADDRESS)).toBe(false)
    expect(await confirmAddress(answering({ status: 200, body: JSON.stringify({ ...IDENTITY, pid: 1 }) }).request, SERVER, ADDRESS)).toBe(false)
    expect(await confirmAddress(answering({ status: 200, body: JSON.stringify(IDENTITY) }, null).request, SERVER, ADDRESS)).toBe(false)
    expect(await confirmAddress(answering({ status: 200, body: JSON.stringify(IDENTITY) }).request, SERVER, 'not an address')).toBe(false)
  })
})

describe('readLimitedText', () => {
  it('reads a body up to the limit, and stops reading a larger one', async () => {
    expect(await readLimitedText(new Response('{"pid":1}'), 64)).toBe('{"pid":1}')
    expect(await readLimitedText(new Response(null), 64)).toBe('')

    let pulled = 0
    let cancelled = false
    const endless = new ReadableStream<Uint8Array>({
      pull: controller => {
        pulled++
        controller.enqueue(new Uint8Array(1024))
      },
      cancel: () => {
        cancelled = true
      }
    })
    expect(await readLimitedText(new Response(endless), 4096)).toBeNull()
    expect(cancelled).toBe(true)
    expect(pulled).toBeLessThanOrEqual(6)
  })
})
