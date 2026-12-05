import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const electron = vi.hoisted(() => {
  const loads: string[] = []
  const images: unknown[] = []
  const menus: unknown[] = []

  /**
   * Gives an image of 16 by 16 pixels at one scale.
   * @returns The image.
   */
  const image = (): object => ({
    getSize: () => ({ width: 16, height: 16 }),
    getScaleFactors: () => [1],
    toBitmap: () => Buffer.alloc(16 * 16 * 4),
    setTemplateImage: () => {},
    addRepresentation: () => {}
  })

  /** A tray icon recording the images it shows. */
  class Tray {
    /**
     * Shows the first image.
     * @param first The image.
     */
    constructor (first: unknown) {
      images.push(first)
    }

    /**
     * Shows an image.
     * @param next The image.
     */
    setImage (next: unknown): void {
      images.push(next)
    }

    setToolTip (): void {}
    setTitle (): void {}

    /**
     * Shows a menu.
     * @param menu The menu.
     */
    setContextMenu (menu: unknown): void {
      menus.push(menu)
    }

    on (): void {}

    /**
     * Tells whether the icon is gone.
     * @returns Never.
     */
    isDestroyed (): boolean {
      return false
    }
  }

  return {
    loads,
    images,
    menus,
    module: {
      Tray,
      Menu: { buildFromTemplate: () => ({}) },
      app: { name: 'Devtool Desktop', getVersion: () => '1.0.0' },
      nativeTheme: { shouldUseDarkColors: false, shouldUseDarkColorsForSystemIntegratedUI: false },
      nativeImage: {
        createFromPath: (file: string) => {
          loads.push(file)
          return image()
        },
        createFromBitmap: () => image()
      }
    }
  }
})

vi.mock('electron', () => electron.module)

const { AppTray } = await import('../../src/main/tray')

/**
 * Gives the tabs of a tray menu for a number of waiting actions.
 * @param waiting The number.
 * @returns One tab waiting for that number.
 */
function tabs (waiting: number): { key: string, label: string, waiting: number, open: () => void }[] {
  return [{ key: 'acme', label: 'Acme', waiting, open: () => {} }]
}

/**
 * Runs the tests of a block as on a system and a version of it.
 * @param platform The system.
 * @param version Its version.
 */
function runOn (platform: NodeJS.Platform, version: string): void {
  const real = process.platform

  beforeAll(() => {
    Object.defineProperty(process, 'platform', { value: platform })
    Object.defineProperty(process, 'getSystemVersion', { value: () => version, configurable: true })
  })

  afterAll(() => {
    Object.defineProperty(process, 'platform', { value: real })
    Reflect.deleteProperty(process, 'getSystemVersion')
  })
}

describe('AppTray on macOS', () => {
  runOn('darwin', '13.0')

  it('builds the menu again for a new number only where its items show one, from macOS 14', () => {
    const before13 = electron.menus.length
    const tray13 = new AppTray('/icons', () => {})
    tray13.setTabs(tabs(1))
    tray13.setTabs(tabs(2))
    expect(electron.menus.length - before13).toBe(2)

    Object.defineProperty(process, 'getSystemVersion', { value: () => '14.4.1', configurable: true })
    const before14 = electron.menus.length
    const tray14 = new AppTray('/icons', () => {})
    tray14.setTabs(tabs(1))
    tray14.setTabs(tabs(2))
    expect(electron.menus.length - before14).toBe(3)
  })
})

describe('AppTray outside macOS', () => {
  runOn('linux', '6.8.0')

  it('loads its icons once per appearance and shows another image only when the dot appears or goes', () => {
    electron.loads.length = 0
    electron.images.length = 0
    const tray = new AppTray('/icons', () => {})
    expect(electron.loads).toHaveLength(1)
    const plain = electron.images[0]

    tray.setTabs(tabs(2))
    expect(electron.images).toHaveLength(2)
    const dotted = electron.images[1]
    expect(dotted).not.toBe(plain)

    tray.setTabs(tabs(3))
    tray.setTabs(tabs(1))
    expect(electron.images).toHaveLength(2)
    expect(electron.loads).toHaveLength(1)

    tray.setTabs(tabs(0))
    expect(electron.images).toHaveLength(3)
    expect(electron.images[2]).toBe(plain)

    tray.setTabs(tabs(4))
    expect(electron.images[3]).toBe(dotted)
    expect(electron.loads).toHaveLength(1)

    tray.applyTheme()
    expect(electron.loads).toHaveLength(2)
    expect(electron.images).toHaveLength(5)
    expect(electron.images[4]).not.toBe(dotted)
  })
})
