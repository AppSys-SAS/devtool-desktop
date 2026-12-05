import type { MenuItemConstructorOptions } from 'electron'
import { describe, expect, it, vi } from 'vitest'
import { CHECK_FOR_UPDATES_LABEL, type MenuActions, applicationMenu } from '../../src/main/menu'

vi.mock('electron', () => ({
  Menu: {
    buildFromTemplate: (template: MenuItemConstructorOptions[]) => template
  }
}))

/**
 * Gives the actions of the application menu, each a mock.
 * @param checks Whether the application checks for updates.
 * @returns The actions.
 */
function actions (checks: boolean): MenuActions {
  return {
    reloadTab: vi.fn(),
    navigate: vi.fn(),
    toggleDevTools: vi.fn(),
    openSettings: vi.fn(),
    nextTab: vi.fn(),
    selectTab: vi.fn(),
    ...(checks ? { checkForUpdates: vi.fn() } : {})
  }
}

/**
 * Builds the template of the application menu.
 * @param given The actions.
 * @param platform The system.
 * @returns The template.
 */
function template (given: MenuActions, platform: NodeJS.Platform): MenuItemConstructorOptions[] {
  return applicationMenu(given, platform) as unknown as MenuItemConstructorOptions[]
}

/**
 * Lists the items of a template and of its submenus.
 * @param items The template.
 * @returns Every item.
 */
function allItems (items: MenuItemConstructorOptions[]): MenuItemConstructorOptions[] {
  return items.flatMap(item => [item, ...(Array.isArray(item.submenu) ? allItems(item.submenu) : [])])
}

/**
 * Clicks a menu item.
 * @param item The item.
 */
function click (item: MenuItemConstructorOptions | undefined): void {
  item?.click?.({} as Electron.MenuItem, undefined, {})
}

describe('applicationMenu', () => {
  it('checks for updates from the macOS application menu, right after About, keeping its other items', () => {
    const given = actions(true)
    const [appMenu] = template(given, 'darwin')
    expect(appMenu?.role).toBe('appMenu')
    const submenu = appMenu?.submenu as MenuItemConstructorOptions[]
    expect(submenu.map(item => item.role ?? item.type ?? item.label)).toEqual([
      'about',
      CHECK_FOR_UPDATES_LABEL,
      'separator',
      'services',
      'separator',
      'hide',
      'hideOthers',
      'unhide',
      'separator',
      'quit'
    ])
    click(submenu[1])
    expect(given.checkForUpdates).toHaveBeenCalledTimes(1)
  })

  it.each(['linux', 'win32'] as const)('checks for updates from a Help menu on %s', platform => {
    const given = actions(true)
    const menus = template(given, platform)
    const help = menus.at(-1)
    expect(help?.label).toBe('Help')
    const submenu = help?.submenu as MenuItemConstructorOptions[]
    expect(submenu.map(item => item.label)).toEqual([CHECK_FOR_UPDATES_LABEL])
    click(submenu[0])
    expect(given.checkForUpdates).toHaveBeenCalledTimes(1)
  })

  it.each(['darwin', 'linux', 'win32'] as const)('lists no check for updates on %s where updates are not checked', platform => {
    const menus = template(actions(false), platform)
    expect(allItems(menus).some(item => item.label === CHECK_FOR_UPDATES_LABEL)).toBe(false)
    expect(menus.some(item => item.label === 'Help')).toBe(false)
    if (platform === 'darwin') {
      expect(menus[0]).toEqual({ role: 'appMenu' })
    }
  })
})
