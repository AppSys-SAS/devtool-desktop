import path from 'node:path'
import { type BaseWindow, Menu, type MenuItemConstructorOptions, type NativeImage, Tray, app, nativeImage, nativeTheme } from 'electron'

/**
 * Gives the file of the tray icon: on macOS a template image, which the system colors like the menu bar, elsewhere the
 * glyph that stands out on the taskbar.
 * @param platform The system.
 * @param darkTaskbar Whether the taskbar is dark.
 * @returns The name of the file in the folder of the tray icons.
 */
export function trayIconFile (platform: NodeJS.Platform, darkTaskbar: boolean): string {
  if (platform === 'darwin') {
    return 'trayTemplate.png'
  }
  return darkTaskbar ? 'tray-on-dark.png' : 'tray-on-light.png'
}

/**
 * Lists the items of the tray menu: the name and version of the application, where its update stands, Open and Quit.
 * @param name The name of the application.
 * @param version Its version.
 * @param open Shows the window.
 * @param updateItems The items telling where the update of the application stands.
 * @returns The items.
 */
export function trayMenuItems (name: string, version: string, open: () => void, updateItems: MenuItemConstructorOptions[] = []): MenuItemConstructorOptions[] {
  return [
    { label: `${name} (${version})`, enabled: false },
    ...updateItems,
    { label: 'Open', click: () => open() },
    { type: 'separator' },
    { label: 'Quit', role: 'quit' }
  ]
}

/**
 * Gives the folder of the tray icons.
 * @param mainFolder The folder of the built main process.
 * @returns The folder.
 */
export function trayIconsFolder (mainFolder: string): string {
  return path.join(mainFolder, '..', '..', 'resources', 'tray')
}

/** The icon of the application in the macOS menu bar or the notification area of the taskbar. */
export class AppTray {
  private readonly _tray: Tray

  private readonly _folder: string

  private readonly _open: () => void

  /**
   * Shows the icon and its menu.
   * @param folder The folder of the tray icons.
   * @param open Shows the window, also on a click of the icon outside macOS.
   */
  constructor (folder: string, open: () => void) {
    this._folder = folder
    this._open = open
    this._tray = new Tray(this.icon())
    this._tray.setToolTip(app.name)
    this.setUpdateItems([])
    if (process.platform !== 'darwin') {
      this._tray.on('click', () => open())
    }
  }

  /**
   * Shows in the menu where the update of the application stands, unless the icon is gone.
   * @param updateItems The items telling where the update stands.
   */
  setUpdateItems (updateItems: MenuItemConstructorOptions[]): void {
    if (this._tray.isDestroyed()) {
      return
    }
    this._tray.setContextMenu(Menu.buildFromTemplate(trayMenuItems(app.name, app.getVersion(), this._open, updateItems)))
  }

  /**
   * Gives the icon the colors of the current appearance of the taskbar.
   */
  applyTheme (): void {
    this._tray.setImage(this.icon())
  }

  /**
   * Loads the icon suiting the system and the appearance of its taskbar.
   * @returns The icon, at every scale its folder holds.
   */
  private icon (): NativeImage {
    const dark = process.platform === 'win32' ? nativeTheme.shouldUseDarkColorsForSystemIntegratedUI : nativeTheme.shouldUseDarkColors
    const image = nativeImage.createFromPath(path.join(this._folder, trayIconFile(process.platform, dark)))
    image.setTemplateImage(process.platform === 'darwin')
    return image
  }
}

/**
 * Adds to the macOS dock menu an item showing the window, listed only while the window is hidden.
 * @param window The window.
 * @param open Shows the window.
 */
export function addDockItem (window: BaseWindow, open: () => void): void {
  /**
   * Sets the dock menu, its item listed or not.
   * @param listed Whether the item is listed.
   */
  const setMenu = (listed: boolean): void => {
    app.dock?.setMenu(Menu.buildFromTemplate([{ id: 'open', label: 'Open', visible: listed, click: () => open() }]))
  }
  setMenu(!window.isVisible())
  window.on('show', () => setMenu(false))
  window.on('hide', () => setMenu(true))
}
