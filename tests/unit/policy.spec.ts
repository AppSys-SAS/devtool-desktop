import { describe, expect, it } from 'vitest'
import { MAX_WAITING, badgeNeedsSetting, externalHandling, isExternalAllowed, isPermissionGranted, originOf, pageAddress, pageOf, rateLimit, waitingCountOf, waitingGrew } from '../../src/main/policy'

describe('externalHandling', () => {
  it('opens web and mail links, asks for links of other applications, refuses the others', () => {
    expect(externalHandling('https://example.com/a')).toBe('open')
    expect(externalHandling('MAILTO:someone@example.com')).toBe('open')
    for (const url of ['vscode://file/x', 'jetbrains://idea/navigate?x=1', 'slack://open', 'zoommtg:join?x', 'x-custom.app+1:go']) {
      expect(externalHandling(url)).toBe('ask')
    }
    for (const url of ['file:///etc/passwd', ['javascript', 'alert(1)'].join(':'), 'data:text/html,x', 'blob:https://a/b', 'about:blank', 'view-source:https://a', 'chrome://settings', 'ms-msdt:/id x', 'search-ms:query=x', 'MS-MSDT:x', 'ms-word:ofe|u|https://x/d.docx', 'microsoft-edge:https://x', 'shell:startup', 'C:\\Windows\\System32\\calc.exe', 'c:/x', 'z:foo', 'not a url', '']) {
      expect(externalHandling(url)).toBe('refuse')
    }
  })
})

describe('isExternalAllowed', () => {
  it('hands http, https and mailto links to the system only', () => {
    expect(isExternalAllowed('https://example.com/a')).toBe(true)
    expect(isExternalAllowed('http://example.com')).toBe(true)
    expect(isExternalAllowed('mailto:someone@example.com')).toBe(true)
    for (const url of ['file:///etc/passwd', ['javascript', 'alert(1)'].join(':'), 'vscode://file/x', 'smb://host/share', 'not a url', '']) {
      expect(isExternalAllowed(url)).toBe(false)
    }
  })
})

describe('originOf', () => {
  it('gives the origin, null for opaque or invalid URLs', () => {
    expect(originOf('http://127.0.0.1:6731/terminals?x=1')).toBe('http://127.0.0.1:6731')
    expect(originOf('about:blank')).toBeNull()
    expect(originOf('nope')).toBeNull()
  })
})

describe('pageOf', () => {
  it('gives the path and query of a page on the origin of the address, without its fragment', () => {
    expect(pageOf('https://devtool.example.dev/p/acme?tab=logs#end', 'https://devtool.example.dev')).toBe('/p/acme?tab=logs')
    expect(pageOf('http://127.0.0.1:6731/other', 'http://127.0.0.1:6731/start')).toBe('/other')
  })

  it('gives an empty string for the address itself, null for a page on another origin or an invalid URL', () => {
    expect(pageOf('http://127.0.0.1:6731/', 'http://127.0.0.1:6731')).toBe('')
    expect(pageOf('http://127.0.0.1:6731/#top', 'http://127.0.0.1:6731')).toBe('')
    expect(pageOf('http://127.0.0.1:6731/start', 'http://127.0.0.1:6731/start')).toBe('')
    expect(pageOf('http://127.0.0.1:6730/environment', 'http://127.0.0.1:6731')).toBeNull()
    expect(pageOf('about:blank', 'http://127.0.0.1:6731')).toBeNull()
    expect(pageOf('blob:http://127.0.0.1:6731/3f2a', 'http://127.0.0.1:6731')).toBeNull()
    expect(pageOf('nope', 'nope')).toBeNull()
  })
})

describe('pageAddress', () => {
  it('opens the page on the origin of the address, the address itself for an empty page', () => {
    expect(pageAddress('https://devtool.example.dev', '/p/acme?tab=logs')).toBe('https://devtool.example.dev/p/acme?tab=logs')
    expect(pageAddress('http://127.0.0.1:6731/start', '/other')).toBe('http://127.0.0.1:6731/other')
    expect(pageAddress('http://127.0.0.1:6731/start', '')).toBe('http://127.0.0.1:6731/start')
  })

  it('keeps a page whose path starts with two slashes on the origin of the address', () => {
    const page = pageOf('http://127.0.0.1:6731//example.org/x', 'http://127.0.0.1:6731')
    expect(page).toBe('//example.org/x')
    expect(originOf(pageAddress('https://devtool.example.dev', page ?? ''))).toBe('https://devtool.example.dev')
  })

  it('gives the address itself for a page that would open on another origin', () => {
    expect(pageAddress('https://devtool.example.dev', 'http://127.0.0.1:6731/3f2a')).toBe('https://devtool.example.dev')
    expect(pageAddress('https://devtool.example.dev', '@example.org/x')).toBe('https://devtool.example.dev')
  })
})

describe('rateLimit', () => {
  it('allows a number of times in a sliding window', () => {
    let now = 0
    const allowed = rateLimit(2, 1000, () => now)
    expect([allowed(), allowed(), allowed()]).toEqual([true, true, false])
    now = 999
    expect(allowed()).toBe(false)
    now = 1000
    expect([allowed(), allowed(), allowed()]).toEqual([true, true, false])
  })
})

describe('isPermissionGranted', () => {
  const devtools = new Set(['http://127.0.0.1:6731', 'http://127.0.0.1:6730'])

  it('grants notifications and the clipboard to known devtools', () => {
    for (const permission of ['notifications', 'clipboard-read', 'clipboard-sanitized-write']) {
      expect(isPermissionGranted(permission, 'http://127.0.0.1:6731', null, devtools)).toBe(true)
    }
  })

  it('refuses other permissions, other origins and frames embedded elsewhere', () => {
    expect(isPermissionGranted('media', 'http://127.0.0.1:6731', null, devtools)).toBe(false)
    expect(isPermissionGranted('geolocation', 'http://127.0.0.1:6731', null, devtools)).toBe(false)
    expect(isPermissionGranted('notifications', 'https://example.com', null, devtools)).toBe(false)
    expect(isPermissionGranted('notifications', 'https://example.com', 'http://127.0.0.1:6731', devtools)).toBe(false)
    expect(isPermissionGranted('notifications', 'http://127.0.0.1:6731', 'https://example.com', devtools)).toBe(false)
    expect(isPermissionGranted('notifications', null, null, devtools)).toBe(false)
  })
})

describe('waitingCountOf', () => {
  it('takes whole numbers from 0 to the largest one allowed', () => {
    for (const count of [0, 1, 62, MAX_WAITING]) {
      expect(waitingCountOf(count)).toBe(count)
    }
  })

  it('refuses anything else', () => {
    for (const value of [undefined, null, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, MAX_WAITING + 1, '3', 3n, {}, [3], true]) {
      expect(waitingCountOf(value)).toBeNull()
    }
  })
})

describe('badgeNeedsSetting', () => {
  it('sets the badge when it shows another number than a positive total', () => {
    expect(badgeNeedsSetting(3, 9)).toBe(true)
    expect(badgeNeedsSetting(3, 0)).toBe(true)
    expect(badgeNeedsSetting(3, 3)).toBe(false)
  })

  it('always clears the badge for a total of 0, a mark without a number reading as 0', () => {
    expect(badgeNeedsSetting(0, 0)).toBe(true)
    expect(badgeNeedsSetting(0, 9)).toBe(true)
  })
})

describe('waitingGrew', () => {
  const before = new Map([['a', 1], ['b', 0]])

  it('tells that a tab waits for more, even when another waits for less and the total stays the same', () => {
    expect(waitingGrew(before, [{ key: 'a', waiting: 0 }, { key: 'b', waiting: 1 }])).toBe(true)
    expect(waitingGrew(before, [{ key: 'a', waiting: 2 }, { key: 'b', waiting: 0 }])).toBe(true)
    expect(waitingGrew(before, [{ key: 'a', waiting: 1 }, { key: 'c', waiting: 1 }])).toBe(true)
  })

  it('tells nothing grew when every tab waits for as much or less, or a tab is gone', () => {
    expect(waitingGrew(before, [{ key: 'a', waiting: 1 }, { key: 'b', waiting: 0 }])).toBe(false)
    expect(waitingGrew(before, [{ key: 'a', waiting: 0 }])).toBe(false)
    expect(waitingGrew(before, [{ key: 'c', waiting: 0 }])).toBe(false)
    expect(waitingGrew(new Map(), [])).toBe(false)
  })
})
