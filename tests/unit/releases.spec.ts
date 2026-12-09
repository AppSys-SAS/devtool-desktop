import { describe, expect, it } from 'vitest'
import { NODE_INDEX_URL, REGISTRY_URL, Releases, RemoteList, nodeLines, publishedVersions } from '../../src/main/launchers/releases'
import { newestFirst } from '../../src/shared/devtool'

describe('newestFirst', () => {
  it('orders versions by their numbers, a release before its previews', () => {
    expect(['1.9.0', '1.10.0', '2.0.0-beta.1', '2.0.0', '1.10.0-rc.1', 'v24.10.0'].sort(newestFirst)).toEqual(['v24.10.0', '2.0.0', '2.0.0-beta.1', '1.10.0', '1.10.0-rc.1', '1.9.0'])
  })
})

describe('publishedVersions', () => {
  it('lists the releases that are not deprecated, newest first', () => {
    const document = {
      'dist-tags': { latest: '1.10.0' },
      'versions': { '1.9.0': {}, '1.10.0': {}, '2.0.0-beta.1': {}, '1.3.0': { deprecated: 'broken' }, 'not-a-version': {} }
    }
    expect(publishedVersions(document)).toEqual(['1.10.0', '1.9.0'])
  })

  it('refuses a document without versions', () => {
    expect(() => publishedVersions({ error: 'not found' })).toThrow('the npm registry gave no versions')
    expect(() => publishedVersions({ versions: [] })).toThrow('the npm registry gave no versions')
    expect(() => publishedVersions(null)).toThrow()
  })
})

describe('nodeLines', () => {
  it('gives the newest release of each long-term support line the devtool runs on', () => {
    const index = [
      { version: 'v27.0.0', lts: false },
      { version: 'v26.1.0', lts: 'Lambda' },
      { version: 'v26.0.0', lts: false },
      { version: 'v24.23.0', lts: 'Krypton' },
      { version: 'v24.22.0', lts: 'Krypton' },
      { version: 'v22.20.0', lts: 'Jod' },
      { version: 'v24.9.9-rc', lts: 'Krypton' },
      'junk'
    ]
    expect(nodeLines(index)).toEqual([{ major: 26, latest: 'v26.1.0' }, { major: 24, latest: 'v24.23.0' }])
  })

  it('refuses a document that is not a list', () => {
    expect(() => nodeLines({})).toThrow('nodejs.org gave no releases')
  })
})

describe('RemoteList', () => {
  /**
   * Builds a fetch function answering a JSON document and counting its calls.
   * @param body The document.
   * @param status The status of the answer.
   * @returns The function and its calls.
   */
  function fakeFetch (body: unknown, status = 200): { fetcher: (url: string, init: RequestInit) => Promise<Response>, calls: { url: string, init: RequestInit }[] } {
    const calls: { url: string, init: RequestInit }[] = []
    return {
      calls,
      fetcher: async (url, init) => {
        calls.push({ url, init })
        return new Response(JSON.stringify(body), { status })
      }
    }
  }

  it('reads once per period, sharing a read in progress', async () => {
    let now = 0
    const { fetcher, calls } = fakeFetch({ versions: { '1.0.1': {} } })
    const list = new RemoteList(fetcher, REGISTRY_URL, 'application/vnd.npm.install-v1+json', publishedVersions, () => now)
    expect(await Promise.all([list.items(), list.items()])).toEqual([['1.0.1'], ['1.0.1']])
    expect(calls).toHaveLength(1)
    expect(calls[0]?.init.headers).toEqual({ accept: 'application/vnd.npm.install-v1+json' })
    expect(calls[0]?.init.signal).toBeInstanceOf(AbortSignal)
    now += 4 * 60_000
    await list.items()
    expect(calls).toHaveLength(1)
    now += 2 * 60_000
    await list.items()
    expect(calls).toHaveLength(2)
  })

  it('tells why a list could not be read, giving that failure again for 30 seconds before reading again', async () => {
    const refused = new RemoteList(async () => {
      throw new TypeError('fetch failed')
    }, REGISTRY_URL, 'application/json', publishedVersions)
    await expect(refused.items()).rejects.toThrow('registry.npmjs.org could not be reached: fetch failed')

    let now = 0
    const { fetcher, calls } = fakeFetch({}, 503)
    const failing = new RemoteList(fetcher, NODE_INDEX_URL, 'application/json', nodeLines, () => now)
    await expect(failing.items()).rejects.toThrow('nodejs.org answered 503')
    now += 29_000
    await expect(failing.items()).rejects.toThrow('nodejs.org answered 503')
    expect(calls).toHaveLength(1)
    now += 2000
    await expect(failing.items()).rejects.toThrow('nodejs.org answered 503')
    expect(calls).toHaveLength(2)

    const broken = new RemoteList(async () => new Response('not json'), NODE_INDEX_URL, 'application/json', nodeLines)
    await expect(broken.items()).rejects.toThrow('nodejs.org gave no releases')
  })
})

describe('Releases', () => {
  it('gives the newest release of a line of Node.js, null when unknown or unreadable', async () => {
    const releases = new Releases(async url => new Response(JSON.stringify(url === NODE_INDEX_URL ? [{ version: 'v24.23.0', lts: 'Krypton' }] : {})))
    expect(await releases.nodeRelease(24)).toBe('v24.23.0')
    expect(await releases.nodeRelease(26)).toBeNull()
    const offline = new Releases(async () => {
      throw new TypeError('fetch failed')
    })
    expect(await offline.nodeRelease(24)).toBeNull()
  })
})
