import { existsSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { trayIconFile, trayIconsFolder, trayMenuItems } from '../../src/main/tray'

vi.mock('electron', () => ({}))

describe('trayIconFile', () => {
  it('gives macOS a template image, and the other systems the glyph standing out on their taskbar', () => {
    expect(trayIconFile('darwin', false)).toBe('trayTemplate.png')
    expect(trayIconFile('darwin', true)).toBe('trayTemplate.png')
    expect(trayIconFile('win32', true)).toBe('tray-on-dark.png')
    expect(trayIconFile('win32', false)).toBe('tray-on-light.png')
    expect(trayIconFile('linux', true)).toBe('tray-on-dark.png')
    expect(trayIconFile('linux', false)).toBe('tray-on-light.png')
  })

  it('finds every icon at both scales in the folder the built main process resolves', () => {
    const folder = trayIconsFolder(path.join(import.meta.dirname, '..', '..', 'out', 'main'))
    for (const file of ['trayTemplate.png', 'tray-on-dark.png', 'tray-on-light.png']) {
      expect(existsSync(path.join(folder, file))).toBe(true)
      expect(existsSync(path.join(folder, file.replace('.png', '@2x.png')))).toBe(true)
    }
  })
})

describe('trayMenuItems', () => {
  it('lists the name and version, disabled, then Open and Quit', () => {
    const open = vi.fn()
    const items = trayMenuItems('Devtool Desktop', '1.2.3', open)
    expect(items.map(({ label, type, role, enabled }) => ({ label, type, role, enabled }))).toEqual([
      { label: 'Devtool Desktop (1.2.3)', type: undefined, role: undefined, enabled: false },
      { label: 'Open', type: undefined, role: undefined, enabled: undefined },
      { label: undefined, type: 'separator', role: undefined, enabled: undefined },
      { label: 'Quit', type: undefined, role: 'quit', enabled: undefined }
    ])
    expect(open).not.toHaveBeenCalled()
    items[1]?.click?.({} as Electron.MenuItem, undefined, {})
    expect(open).toHaveBeenCalledTimes(1)
  })

  it('lists where the update stands right under the version', () => {
    const items = trayMenuItems('Devtool Desktop', '1.2.3', vi.fn(), [{ label: 'Restart to Update (1.3.0)' }])
    expect(items.map(item => item.label ?? item.type)).toEqual(['Devtool Desktop (1.2.3)', 'Restart to Update (1.3.0)', 'Open', 'separator', 'Quit'])
  })
})
