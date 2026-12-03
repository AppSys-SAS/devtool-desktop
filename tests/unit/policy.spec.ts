import { describe, expect, it } from 'vitest'
import { externalHandling, isExternalAllowed, isPermissionGranted, originOf, rateLimit } from '../../src/main/policy'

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
