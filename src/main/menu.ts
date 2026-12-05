import { Menu, type MenuItemConstructorOptions } from 'electron'

/** Actions of the application menu. */
export interface MenuActions {
  reloadTab: () => void
  navigate: (step: -1 | 1) => void
  toggleDevTools: () => void
  openSettings: () => void
  nextTab: (step: 1 | -1) => void
  selectTab: (index: number) => void
  /** Checks for a new version of the application, absent where updates are not checked. */
  checkForUpdates?: () => void
}

/** Label of the item checking for a new version of the application. */
export const CHECK_FOR_UPDATES_LABEL = 'Check for Updates…'

/** An action of the context menu of a tab. */
export type TabAction = 'reload' | 'open' | 'copy' | 'stop' | 'restart' | 'logs'

/** An item of the context menu of a tab. */
export interface TabMenuItem {
  action: TabAction
  label: string
}

/**
 * Lists the items of the context menu of a tab.
 * @param hasLauncher Whether a launcher started the devtool of the tab.
 * @returns The items, a null item standing for a separator.
 */
export function tabMenuItems (hasLauncher: boolean): (TabMenuItem | null)[] {
  return [
    { action: 'reload', label: 'Reload' },
    { action: 'open', label: 'Open in Browser' },
    { action: 'copy', label: 'Copy URL' },
    null,
    { action: 'stop', label: 'Stop' },
    ...(hasLauncher ? [{ action: 'restart', label: 'Restart' } as const, { action: 'logs', label: 'Logs' } as const] : [])
  ]
}

/**
 * Builds the context menu of a tab.
 * @param hasLauncher Whether a launcher started the devtool of the tab.
 * @param run Runs an action.
 * @returns The menu.
 */
export function tabMenu (hasLauncher: boolean, run: (action: TabAction) => void): Menu {
  return Menu.buildFromTemplate(tabMenuItems(hasLauncher).map(item => item
    ? { id: item.action, label: item.label, click: () => run(item.action) }
    : { type: 'separator' }))
}

/**
 * Builds the application menu. Editing shortcuts are left to the pages outside macOS, where terminals use them. The item
 * checking for updates follows About in the macOS application menu, and is in a Help menu elsewhere.
 * @param actions The actions.
 * @param platform The system.
 * @returns The menu.
 */
export function applicationMenu (actions: MenuActions, platform: NodeJS.Platform = process.platform): Menu {
  const mac = platform === 'darwin'
  const tabNumbers: MenuItemConstructorOptions[] = mac
    ? Array.from({ length: 9 }, (_, index) => ({ label: `Tab ${index + 1}`, accelerator: `Cmd+${index + 1}`, click: () => actions.selectTab(index) }))
    : []
  const { checkForUpdates } = actions
  const checkItems: MenuItemConstructorOptions[] = checkForUpdates
    ? [{ id: 'check-for-updates', label: CHECK_FOR_UPDATES_LABEL, click: () => checkForUpdates() }]
    : []
  const appMenu: MenuItemConstructorOptions = checkItems.length
    ? {
        role: 'appMenu',
        submenu: [
          { role: 'about' },
          ...checkItems,
          { type: 'separator' },
          { role: 'services' },
          { type: 'separator' },
          { role: 'hide' },
          { role: 'hideOthers' },
          { role: 'unhide' },
          { type: 'separator' },
          { role: 'quit' }
        ]
      }
    : { role: 'appMenu' }
  const template: MenuItemConstructorOptions[] = [
    ...(mac ? [appMenu, { role: 'editMenu' } as const] : []),
    {
      label: 'View',
      submenu: [
        { label: 'Reload Tab', accelerator: mac ? 'Cmd+R' : 'F5', click: () => actions.reloadTab() },
        { id: 'back', label: 'Back', ...(mac ? { accelerator: 'Cmd+[' } : {}), click: () => actions.navigate(-1) },
        { id: 'forward', label: 'Forward', ...(mac ? { accelerator: 'Cmd+]' } : {}), click: () => actions.navigate(1) },
        { label: 'Toggle Developer Tools', accelerator: mac ? 'Alt+Cmd+I' : 'Ctrl+Shift+I', click: () => actions.toggleDevTools() },
        { type: 'separator' },
        { label: 'Next Tab', accelerator: 'Ctrl+Tab', click: () => actions.nextTab(1) },
        { label: 'Previous Tab', accelerator: 'Ctrl+Shift+Tab', click: () => actions.nextTab(-1) },
        ...tabNumbers,
        { type: 'separator' },
        { label: 'Settings', accelerator: 'CmdOrCtrl+,', click: () => actions.openSettings() },
        ...(mac ? [{ type: 'separator' } as const, { role: 'togglefullscreen' } as const] : [])
      ]
    },
    ...(mac ? [{ role: 'windowMenu' } as const] : []),
    ...(!mac && checkItems.length ? [{ label: 'Help', submenu: checkItems }] : [])
  ]
  return Menu.buildFromTemplate(template)
}
