import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const electron = vi.hoisted(() => {
  const loads: string[] = []
  const images: unknown[] = []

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
    setContextMenu (): void {}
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

describe('AppTray outside macOS', () => {
  const platform = process.platform

  beforeAll(() => {
    Object.defineProperty(process, 'platform', { value: 'linux' })
  })

  afterAll(() => {
    Object.defineProperty(process, 'platform', { value: platform })
  })

  it('loads its icons once per appearance and shows another image only when the dot appears or goes', () => {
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
