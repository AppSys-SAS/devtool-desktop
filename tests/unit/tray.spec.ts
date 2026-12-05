import { existsSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { type TrayTab, menuBadgesShown, paintWaitingDot, trayIconFile, trayIconsFolder, trayMenuItems, trayMenuKey } from '../../src/main/tray'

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

  it('lists the tabs between separators, each opening its own, with a badge for those waiting when badges are shown', () => {
    const first = vi.fn()
    const second = vi.fn()
    const tabs = [
      { key: 'a', label: 'Acme', waiting: 3, open: first },
      { key: 'b', label: 'Shop', waiting: 0, open: second }
    ]
    const items = trayMenuItems('Devtool Desktop', '1.2.3', vi.fn(), [], tabs, true)
    expect(items.map(item => item.label ?? item.type)).toEqual(['Devtool Desktop (1.2.3)', 'separator', 'Acme', 'Shop', 'separator', 'Open', 'separator', 'Quit'])
    expect(items[2]?.badge).toEqual({ type: 'none', content: '3' })
    expect(items[3]?.badge).toBeUndefined()
    items[3]?.click?.({} as Electron.MenuItem, undefined, {})
    expect(second).toHaveBeenCalledTimes(1)
    expect(first).not.toHaveBeenCalled()
    expect(trayMenuItems('Devtool Desktop', '1.2.3', vi.fn(), [], tabs, false)[2]?.badge).toBeUndefined()
  })
})

describe('menuBadgesShown', () => {
  it('shows menu badges on macOS 14 and later only', () => {
    expect(menuBadgesShown('darwin', '14.0')).toBe(true)
    expect(menuBadgesShown('darwin', '15.4.1')).toBe(true)
    expect(menuBadgesShown('darwin', '13.7.2')).toBe(false)
    expect(menuBadgesShown('win32', '10.0.22631')).toBe(false)
    expect(menuBadgesShown('linux', '6.8.0')).toBe(false)
  })
})

describe('trayMenuKey', () => {
  /**
   * Gives a tab of the tray menu.
   * @param label Its label.
   * @param waiting Its number of waiting actions.
   * @returns The tab.
   */
  const tab = (label: string, waiting: number): TrayTab => ({ key: label, label, waiting, open: vi.fn() })

  it('changes with the numbers only when the menu shows them', () => {
    expect(trayMenuKey([tab('Acme', 1)], false)).toBe(trayMenuKey([tab('Acme', 3)], false))
    expect(trayMenuKey([tab('Acme', 1)], true)).not.toBe(trayMenuKey([tab('Acme', 3)], true))
  })

  it('changes with the tabs and their labels', () => {
    expect(trayMenuKey([tab('Acme', 0)], false)).not.toBe(trayMenuKey([tab('Shop', 0)], false))
    expect(trayMenuKey([tab('Acme', 0)], false)).not.toBe(trayMenuKey([tab('Acme', 0), tab('Shop', 0)], false))
  })
})

describe('paintWaitingDot', () => {
  const size = 16

  /**
   * Gives a pixel of a bitmap.
   * @param bitmap The pixels, 4 bytes each.
   * @param x Its column.
   * @param y Its row.
   * @returns Its blue, green, red and alpha bytes.
   */
  const pixel = (bitmap: Buffer, x: number, y: number): number[] => [...bitmap.subarray((y * size + x) * 4, (y * size + x) * 4 + 4)]

  it('draws an opaque red dot in the top right corner, leaves the rest of the icon and the given pixels as they were', () => {
    const icon = Buffer.alloc(size * size * 4, 0)
    icon.fill(200, (8 * size + 2) * 4, (8 * size + 3) * 4)
    const painted = paintWaitingDot(icon, size, size)
    expect(pixel(painted, 12, 4)).toEqual([48, 59, 255, 255])
    expect(pixel(painted, 2, 8)).toEqual([200, 200, 200, 200])
    expect(pixel(painted, 0, 0)).toEqual([0, 0, 0, 0])
    expect(pixel(painted, 15, 15)).toEqual([0, 0, 0, 0])
    expect(pixel(icon, 12, 4)).toEqual([0, 0, 0, 0])
  })

  it('blends the edge of the dot over the icon, premultiplied', () => {
    const icon = Buffer.alloc(size * size * 4, 255)
    const painted = paintWaitingDot(icon, size, size)
    const edge = pixel(painted, 8, 4)
    expect(edge[3]).toBe(255)
    expect(edge[0]).toBeGreaterThan(48)
    expect(edge[0]).toBeLessThan(255)
  })
})
