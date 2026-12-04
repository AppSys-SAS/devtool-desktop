import { EventEmitter } from 'node:events'
import path from 'node:path'
import { BaseWindow, type Rectangle, WebContentsView, app, nativeTheme, screen } from 'electron'
import type { ChromeColors, TitleBarLayout } from '../shared/api'
import { guardAppContents } from './security'
import type { Bounds } from './window-state'

/** Height of the tab strip. */
export const TITLE_BAR_HEIGHT = 40

/** Room left on the right for the window buttons drawn over the tab strip on Windows and Linux. */
const OVERLAY_WIDTH = 140

/** Position of the macOS window buttons, centered in the tab strip. */
const TRAFFIC_LIGHTS = { x: 14, y: 13 }

/** Width of the three macOS window buttons. */
const TRAFFIC_LIGHTS_WIDTH = 54

/** Colors of the window, matching those of the interface. */
export const THEME_COLORS = {
  light: { strip: '#fafafa', background: '#f0f0f0', foreground: '#0a0a0a' },
  dark: { strip: '#171717', background: '#0a0a0a', foreground: '#fafafa' }
} as const

/**
 * Gives the colors of the current system appearance.
 * @returns The colors.
 */
export function themeColors (): (typeof THEME_COLORS)[keyof typeof THEME_COLORS] {
  return nativeTheme.shouldUseDarkColors ? THEME_COLORS.dark : THEME_COLORS.light
}

/**
 * Tells whether bounds are visible on one of the displays.
 * @param bounds The bounds.
 * @returns True when their top area, where the window is dragged, is on a display.
 */
function isOnScreen (bounds: Bounds): boolean {
  return screen.getAllDisplays().some(({ workArea }: { workArea: Rectangle }) => {
    const horizontal = bounds.x + 100 <= workArea.x + workArea.width && bounds.x + bounds.width - 100 >= workArea.x
    const vertical = bounds.y >= workArea.y - 10 && bounds.y + TITLE_BAR_HEIGHT <= workArea.y + workArea.height
    return horizontal && vertical
  })
}

/** Where the window loads its own interface from. */
export interface RendererSource {
  /** The development server, when running from sources. */
  url: string | null
  /** The built page. */
  file: string
}

/** The window: its own interface over the whole window, and the devtool pages below its tab strip. */
export class AppWindow extends EventEmitter<{ titleBar: [] }> {
  readonly window: BaseWindow

  readonly appView: WebContentsView

  private _shown: WebContentsView | null = null

  private _fullScreen = false

  private _chrome: ChromeColors | null = null

  /** Hides the window once it left full screen, while a close waits for it. */
  private _hideAfterFullScreen: (() => void) | null = null

  /**
   * Opens the window.
   * @param bounds Its last bounds, null for the default size.
   * @param maximized Whether it was maximized.
   * @param preload The preload script of its interface.
   * @param renderer Where its interface comes from.
   */
  constructor (bounds: Bounds | null, maximized: boolean, preload: string, renderer: RendererSource) {
    super()
    const colors = themeColors()
    const platformOptions = process.platform === 'darwin'
      ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: TRAFFIC_LIGHTS }
      : { titleBarStyle: 'hidden' as const, titleBarOverlay: { color: colors.strip, symbolColor: colors.foreground, height: TITLE_BAR_HEIGHT } }
    const usable = bounds && isOnScreen(bounds) ? bounds : null
    this.window = new BaseWindow({
      ...(usable ?? { width: 1280, height: 820 }),
      minWidth: 640,
      minHeight: 400,
      show: false,
      title: 'Devtool Desktop',
      backgroundColor: colors.strip,
      ...platformOptions
    })
    if (!usable) {
      this.window.center()
    }
    this.appView = new WebContentsView({
      webPreferences: {
        preload,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
        spellcheck: false
      }
    })
    this.appView.setBackgroundColor(colors.background)
    guardAppContents(this.appView.webContents)
    this.window.contentView.addChildView(this.appView)
    this.window.on('resize', () => this.layout())
    this.window.on('enter-full-screen', () => this.setFullScreen(true))
    this.window.on('leave-full-screen', () => this.setFullScreen(false))
    this.layout()

    this.appView.webContents.once('did-finish-load', () => {
      if (this.window.isDestroyed()) {
        return
      }
      if (maximized) {
        this.window.maximize()
      }
      this.window.show()
    })
    const load = renderer.url ? this.appView.webContents.loadURL(renderer.url) : this.appView.webContents.loadFile(renderer.file)
    load.catch(() => {
      if (!this.window.isDestroyed()) {
        this.window.show()
      }
    })
    if (process.platform !== 'darwin') {
      this.window.setMenuBarVisibility(false)
    }
  }

  /**
   * Makes closing the window hide it, its pages staying alive, until the application quits.
   * @param quitting Tells whether the application is quitting, when closing really closes the window.
   */
  hideOnClose (quitting: () => boolean): void {
    this.window.on('close', event => {
      if (quitting()) {
        return
      }
      event.preventDefault()
      this.hide()
    })
  }

  /**
   * Hides the window, on macOS leaving full screen first, where hiding would leave an empty space: the window counts
   * as full screen from the start of its entering animation to the end of its leaving one.
   */
  hide (): void {
    const fullScreen = process.platform === 'darwin' && (this._fullScreen || this.window.isFullScreen())
    if (this._hideAfterFullScreen) {
      if (fullScreen) {
        return
      }
      this.dropHideAfterFullScreen()
    }
    if (!fullScreen) {
      this.window.hide()
      return
    }
    this._hideAfterFullScreen = () => {
      this._hideAfterFullScreen = null
      this.window.hide()
    }
    this.window.once('leave-full-screen', this._hideAfterFullScreen)
    this.window.setFullScreen(false)
  }

  /**
   * Shows the window in front of the others, restored when minimized, and cancels a hide waiting for full screen to end;
   * nothing once the window is closed.
   */
  reveal (): void {
    if (this.window.isDestroyed()) {
      return
    }
    this.dropHideAfterFullScreen()
    if (this.window.isMinimized()) {
      this.window.restore()
    }
    this.window.show()
    this.window.focus()
    if (process.platform === 'darwin') {
      app.focus({ steal: true })
    }
  }

  /**
   * Drops the hide waiting for the window to leave full screen, if any.
   */
  private dropHideAfterFullScreen (): void {
    if (this._hideAfterFullScreen) {
      this.window.removeListener('leave-full-screen', this._hideAfterFullScreen)
      this._hideAfterFullScreen = null
    }
  }

  /**
   * Gives the room the interface leaves to the window buttons around the tab strip.
   * @returns The layout of the title bar.
   */
  titleBar (): TitleBarLayout {
    const platform = process.platform
    if (platform === 'darwin') {
      const position = this.window.getWindowButtonPosition() ?? TRAFFIC_LIGHTS
      return { platform, height: TITLE_BAR_HEIGHT, insetLeft: this._fullScreen ? 12 : position.x + TRAFFIC_LIGHTS_WIDTH + 14, insetRight: 0 }
    }
    return { platform, height: TITLE_BAR_HEIGHT, insetLeft: 0, insetRight: OVERLAY_WIDTH }
  }

  /**
   * Adds the view of a devtool below the tab strip, hidden.
   * @param view The view.
   */
  addDevtoolView (view: WebContentsView): void {
    this.window.contentView.addChildView(view)
    this.layout()
  }

  /**
   * Removes the view of a devtool.
   * @param view The view.
   */
  removeDevtoolView (view: WebContentsView): void {
    if (this._shown === view) {
      this._shown = null
    }
    this.window.contentView.removeChildView(view)
  }

  /**
   * Shows one devtool view over the content area, hiding the others.
   * @param view The view, null to show the window's own interface.
   */
  show (view: WebContentsView | null): void {
    if (this._shown === view) {
      return
    }
    this._shown?.setVisible(false)
    this._shown = view
    view?.setVisible(true)
  }

  /**
   * Applies the colors of the system appearance to the window and its buttons.
   */
  applyTheme (): void {
    const colors = themeColors()
    this.window.setBackgroundColor(colors.strip)
    this.appView.setBackgroundColor(colors.background)
    this.applyOverlay()
  }

  /**
   * Gives the window buttons drawn over the tab strip the colors of the strip.
   * @param chrome The colors of the strip, null for those of the system appearance.
   */
  setChrome (chrome: ChromeColors | null): void {
    if (chrome?.background === this._chrome?.background) {
      return
    }
    this._chrome = chrome
    this.applyOverlay()
  }

  /**
   * Colors the window buttons drawn over the tab strip on Windows and Linux like the strip; the macOS buttons keep
   * their own colors.
   */
  private applyOverlay (): void {
    if (process.platform === 'darwin') {
      return
    }
    const colors = themeColors()
    this.window.setTitleBarOverlay({ color: this._chrome?.background ?? colors.strip, symbolColor: this._chrome?.foreground ?? colors.foreground, height: TITLE_BAR_HEIGHT })
  }

  /**
   * Gives the bounds to remember.
   * @returns The bounds of the window when not maximized, and whether it is.
   */
  bounds (): { bounds: Bounds, maximized: boolean } {
    return { bounds: this.window.getNormalBounds(), maximized: this.window.isMaximized() }
  }

  /**
   * Places the views: the interface over the whole window, the devtool views below the tab strip.
   */
  layout (): void {
    const [width = 0, height = 0] = this.window.getContentSize()
    this.appView.setBounds({ x: 0, y: 0, width, height })
    for (const child of this.window.contentView.children) {
      if (child !== this.appView) {
        child.setBounds({ x: 0, y: TITLE_BAR_HEIGHT, width, height: Math.max(0, height - TITLE_BAR_HEIGHT) })
      }
    }
  }

  /**
   * Notes whether the window is full screen, where the macOS window buttons are hidden, and asks again a window that
   * ends entering full screen while a hide waits to leave it, as macOS may drop a request made during the transition.
   * @param fullScreen Whether it is.
   */
  private setFullScreen (fullScreen: boolean): void {
    this._fullScreen = fullScreen
    this.emit('titleBar')
    if (fullScreen && this._hideAfterFullScreen) {
      this.window.setFullScreen(false)
    }
  }
}

/**
 * Gives the preload script of the window's interface.
 * @param mainFolder The folder of the built main process.
 * @returns The path of the script.
 */
export function preloadPath (mainFolder: string): string {
  return path.join(mainFolder, '..', 'preload', 'index.cjs')
}
