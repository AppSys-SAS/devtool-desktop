import { Menu, type MenuItemConstructorOptions } from 'electron'

/** Actions of the application menu. */
export interface MenuActions {
  reloadTab: () => void
  navigate: (step: -1 | 1) => void
  toggleDevTools: () => void
  openSettings: () => void
  nextTab: (step: 1 | -1) => void
  selectTab: (index: number) => void
}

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
 * Builds the application menu. Editing shortcuts are left to the pages outside macOS, where terminals use them.
 * @param actions The actions.
 * @returns The menu.
 */
export function applicationMenu (actions: MenuActions): Menu {
  const mac = process.platform === 'darwin'
  const tabNumbers: MenuItemConstructorOptions[] = mac
    ? Array.from({ length: 9 }, (_, index) => ({ label: `Tab ${index + 1}`, accelerator: `Cmd+${index + 1}`, click: () => actions.selectTab(index) }))
    : []
  const template: MenuItemConstructorOptions[] = [
    ...(mac ? [{ role: 'appMenu' } as const, { role: 'editMenu' } as const] : []),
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
    ...(mac ? [{ role: 'windowMenu' } as const] : [])
  ]
  return Menu.buildFromTemplate(template)
}
