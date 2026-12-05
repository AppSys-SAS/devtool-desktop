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

/** A tab listed in the tray menu. */
export interface TrayTab {
  key: string
  label: string
  /** How many actions of its devtool wait for the person. */
  waiting: number
  /** Shows the window on the tab. */
  open: () => void
}

/** Title shown next to the macOS tray icon while actions wait: a red dot. */
export const WAITING_TITLE = '\u001B[31m●\u001B[0m'

/** Color of the dot drawn on the tray icon while actions wait, as blue, green and red channels. */
const WAITING_DOT_COLOR = [48, 59, 255] as const

/**
 * Lists the items of the tray menu: the name and version of the application, where its update stands, the tabs, Open
 * and Quit.
 * @param name The name of the application.
 * @param version Its version.
 * @param open Shows the window.
 * @param updateItems The items telling where the update of the application stands.
 * @param tabs The tabs, in order.
 * @param badges Whether a tab shows its number of waiting actions in a badge of its item.
 * @returns The items.
 */
export function trayMenuItems (name: string, version: string, open: () => void, updateItems: MenuItemConstructorOptions[] = [], tabs: TrayTab[] = [], badges = false): MenuItemConstructorOptions[] {
  const tabItems: MenuItemConstructorOptions[] = tabs.map(tab => ({
    label: tab.label,
    click: () => tab.open(),
    ...(badges && tab.waiting > 0 ? { badge: { type: 'none', content: String(tab.waiting) } } : {})
  }))
  return [
    { label: `${name} (${version})`, enabled: false },
    ...updateItems,
    ...(tabItems.length ? [{ type: 'separator' } as const, ...tabItems, { type: 'separator' } as const] : []),
    { label: 'Open', click: () => open() },
    { type: 'separator' },
    { label: 'Quit', role: 'quit' }
  ]
}

/**
 * Tells whether menu items can show a badge, as macOS does from version 14.
 * @param platform The system.
 * @param systemVersion The version of the system, such as `14.4.1`.
 * @returns True when they can.
 */
export function menuBadgesShown (platform: NodeJS.Platform, systemVersion: string): boolean {
  return platform === 'darwin' && Number.parseInt(systemVersion, 10) >= 14
}

/**
 * Gives what the tray menu shows of the tabs, to build the menu again only when it changes.
 * @param tabs The tabs, in order.
 * @param badges Whether the items show the number of waiting actions of their tab.
 * @returns A key equal for two lists of tabs the menu shows alike.
 */
export function trayMenuKey (tabs: TrayTab[], badges: boolean): string {
  return JSON.stringify(tabs.map(({ key, label, waiting }) => [key, label, badges ? waiting : null]))
}

/**
 * Draws the dot telling that actions wait in the top right corner of an icon, its edge smoothed.
 * @param bitmap The pixels of the icon, 4 bytes each in blue, green, red, alpha order, alpha premultiplied.
 * @param width Its width in pixels.
 * @param height Its height in pixels.
 * @returns The pixels of the icon with the dot, the given ones left as they were.
 */
export function paintWaitingDot (bitmap: Buffer, width: number, height: number): Buffer {
  const painted = Buffer.from(bitmap)
  const radius = Math.min(width, height) / 4
  const centerX = width - radius
  const centerY = radius
  for (let y = 0; y < Math.ceil(radius * 2); y++) {
    for (let x = Math.floor(width - radius * 2); x < width; x++) {
      const coverage = Math.min(1, Math.max(0, radius + 0.5 - Math.hypot(x + 0.5 - centerX, y + 0.5 - centerY)))
      if (coverage === 0) {
        continue
      }
      const offset = (y * width + x) * 4
      for (let channel = 0; channel < 3; channel++) {
        painted[offset + channel] = Math.round(WAITING_DOT_COLOR[channel]! * coverage + painted[offset + channel]! * (1 - coverage))
      }
      painted[offset + 3] = Math.round(255 * coverage + painted[offset + 3]! * (1 - coverage))
    }
  }
  return painted
}

/**
 * Draws the dot telling that actions wait on an icon, at every scale it holds.
 * @param image The icon.
 * @returns The icon with the dot, the icon itself when it holds no pixels.
 */
function withWaitingDot (image: NativeImage): NativeImage {
  const size = image.getSize()
  let painted: NativeImage | null = null
  for (const scaleFactor of new Set(image.getScaleFactors())) {
    const width = Math.round(size.width * scaleFactor)
    const height = Math.round(size.height * scaleFactor)
    const bitmap = image.toBitmap({ scaleFactor })
    if (bitmap.length !== width * height * 4) {
      continue
    }
    const buffer = paintWaitingDot(bitmap, width, height)
    if (painted) {
      painted.addRepresentation({ scaleFactor, width, height, buffer })
    } else {
      painted = nativeImage.createFromBitmap(buffer, { width, height, scaleFactor })
    }
  }
  return painted ?? image
}

/**
 * Gives the folder of the tray icons.
 * @param mainFolder The folder of the built main process.
 * @returns The folder.
 */
export function trayIconsFolder (mainFolder: string): string {
  return path.join(mainFolder, '..', '..', 'resources', 'tray')
}

/** The icons of the tray for the current appearance of the taskbar. */
interface TrayIcons {
  /** The icon while nothing waits. */
  plain: NativeImage
  /** The icon while actions wait: with a dot outside macOS, the plain one on macOS. */
  waiting: NativeImage
}

/** The icon of the application in the macOS menu bar or the notification area of the taskbar. */
export class AppTray {
  private readonly _tray: Tray

  private readonly _folder: string

  private readonly _open: () => void

  private _updateItems: MenuItemConstructorOptions[] = []

  private _tabs: TrayTab[] = []

  /** What the menu lists of the tabs, to build it again only when that changes. */
  private _listedTabs = ''

  private _waiting = 0

  private _icons: TrayIcons

  /** Whether the menu items can show the number of waiting actions of their tab. */
  private readonly _menuBadges = menuBadgesShown(process.platform, process.getSystemVersion())

  /**
   * Shows the icon and its menu.
   * @param folder The folder of the tray icons.
   * @param open Shows the window, also on a click of the icon outside macOS.
   */
  constructor (folder: string, open: () => void) {
    this._folder = folder
    this._open = open
    this._icons = this.loadIcons()
    this._tray = new Tray(this._icons.plain)
    this._tray.setToolTip(app.name)
    this.buildMenu()
    if (process.platform !== 'darwin') {
      this._tray.on('click', () => open())
    }
  }

  /**
   * Shows in the menu where the update of the application stands, unless the icon is gone.
   * @param updateItems The items telling where the update stands.
   */
  setUpdateItems (updateItems: MenuItemConstructorOptions[]): void {
    this._updateItems = updateItems
    this.buildMenu()
  }

  /**
   * Lists the tabs in the menu and shows whether actions of their devtools wait: a red dot next to the icon on macOS,
   * on the icon elsewhere, and their number in the tooltip; nothing once the icon is gone.
   * @param tabs The tabs, in order.
   */
  setTabs (tabs: TrayTab[]): void {
    this._tabs = tabs
    const listed = trayMenuKey(tabs, this._menuBadges)
    if (listed !== this._listedTabs) {
      this._listedTabs = listed
      this.buildMenu()
    }
    const waiting = tabs.reduce((sum, tab) => sum + tab.waiting, 0)
    if (waiting === this._waiting || this._tray.isDestroyed()) {
      return
    }
    const shown = this._waiting > 0
    this._waiting = waiting
    this._tray.setToolTip(waiting ? `${app.name}: ${waiting} ${waiting === 1 ? 'action' : 'actions'} waiting` : app.name)
    if (process.platform === 'darwin') {
      this._tray.setTitle(waiting ? WAITING_TITLE : '')
    } else if (shown !== (waiting > 0)) {
      this._tray.setImage(this.icon())
    }
  }

  /**
   * Loads the icons again in the colors of the current appearance of the taskbar and shows the one suiting the waiting
   * actions, unless the icon is gone.
   */
  applyTheme (): void {
    if (!this._tray.isDestroyed()) {
      this._icons = this.loadIcons()
      this._tray.setImage(this.icon())
    }
  }

  /**
   * Gives the icon suiting the waiting actions, among those loaded.
   * @returns The icon.
   */
  private icon (): NativeImage {
    return this._waiting > 0 ? this._icons.waiting : this._icons.plain
  }

  /**
   * Builds the menu from where the update stands and the tabs, unless the icon is gone.
   */
  private buildMenu (): void {
    if (this._tray.isDestroyed()) {
      return
    }
    this._tray.setContextMenu(Menu.buildFromTemplate(trayMenuItems(app.name, app.getVersion(), this._open, this._updateItems, this._tabs, this._menuBadges)))
  }

  /**
   * Loads the icon suiting the system and the appearance of its taskbar, and draws once the one telling that actions
   * wait: with a dot outside macOS, where the plain template image is kept.
   * @returns The icons, at every scale their folder holds.
   */
  private loadIcons (): TrayIcons {
    const dark = process.platform === 'win32' ? nativeTheme.shouldUseDarkColorsForSystemIntegratedUI : nativeTheme.shouldUseDarkColors
    const plain = nativeImage.createFromPath(path.join(this._folder, trayIconFile(process.platform, dark)))
    if (process.platform === 'darwin') {
      plain.setTemplateImage(true)
      return { plain, waiting: plain }
    }
    return { plain, waiting: withWaitingDot(plain) }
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
