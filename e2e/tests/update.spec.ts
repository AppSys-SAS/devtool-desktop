import { type ElectronApplication, type Locator, type Page, expect, test } from '@playwright/test'
import { CHANNELS, type DesktopApi, type UpdateState } from '../../src/shared/api'
import { type Sandbox, appPage, createSandbox, launchApp, tabStrip } from '../helpers'

let sandbox: Sandbox
let app: ElectronApplication | null = null

/**
 * Makes the main process send the window the given update state in place of its own, from now on, and sends the state
 * again.
 * @param application The application.
 * @param page The page of the window's interface.
 * @param update The update state.
 */
async function showUpdate (application: ElectronApplication, page: Page, update: UpdateState): Promise<void> {
  await application.evaluate(({ webContents }, { given, channel }) => {
    const store = globalThis as unknown as { injectedUpdate: UpdateState, sendsInjected?: boolean }
    store.injectedUpdate = given
    if (store.sendsInjected) {
      return
    }
    store.sendsInjected = true
    const contents = webContents.getAllWebContents().find(item => item.getURL().startsWith('file:'))!
    const send = contents.send.bind(contents)
    contents.send = (name: string, ...args: unknown[]) => {
      send(name, ...(name === channel ? [{ ...(args[0] as object), update: store.injectedUpdate }] : args))
    }
  }, { given: update, channel: CHANNELS.state })
  await page.evaluate(async () => (window as unknown as { desktop: DesktopApi }).desktop.closePanel())
}

/**
 * Replaces the answer of the main process to the update button by a recorder of what each click offered.
 * @param application The application.
 */
async function recordUpdateApplications (application: ElectronApplication): Promise<void> {
  await application.evaluate(({ ipcMain }, channel) => {
    const store = globalThis as unknown as { updateApplications: unknown[] }
    store.updateApplications = []
    ipcMain.removeHandler(channel)
    ipcMain.handle(channel, (_event, offered: unknown) => {
      store.updateApplications.push(offered)
    })
  }, CHANNELS.applyUpdate)
}

/**
 * Lists what each click of the update button offered to the main process.
 * @param application The application.
 * @returns What each click offered, in order.
 */
async function updateApplications (application: ElectronApplication): Promise<unknown[]> {
  return application.evaluate(() => (globalThis as unknown as { updateApplications: unknown[] }).updateApplications)
}

/**
 * Resolves a color variable of the interface the way computed styles give it.
 * @param page The page of the window's interface.
 * @param variable The variable, such as `--valid`.
 * @returns The color.
 */
async function themeColor (page: Page, variable: string): Promise<string> {
  return page.evaluate(name => {
    const probe = document.createElement('span')
    probe.style.color = `var(${name})`
    document.body.append(probe)
    const color = getComputedStyle(probe).color
    probe.remove()
    return color
  }, variable)
}

/**
 * Reads the color of an element.
 * @param locator The element.
 * @returns Its computed color.
 */
async function colorOf (locator: Locator): Promise<string> {
  return locator.evaluate(element => getComputedStyle(element).color)
}

test.beforeEach(() => {
  sandbox = createSandbox()
})

test.afterEach(async () => {
  await app?.close()
  app = null
  sandbox.dispose()
})

test('shows a button at the right end of the tab strip while an update is found, which restarts on a version ready or opens the page of one to download', async () => {
  const electronApp = await launchApp(sandbox)
  app = electronApp
  const page = await appPage(electronApp)
  const strip = tabStrip(page)
  await expect(strip.getByRole('button', { name: 'Settings' })).toBeVisible()
  const button = strip.locator('[data-update]')
  await expect(button).toHaveCount(0)
  await recordUpdateApplications(electronApp)
  const green = await themeColor(page, '--valid')
  const grey = await themeColor(page, '--muted-foreground')
  expect(green).not.toBe(grey)

  await showUpdate(electronApp, page, { kind: 'downloading', version: '9.1.0' })
  await expect(button).toHaveAccessibleName('Downloading 9.1.0…')
  await expect(button).toHaveAttribute('title', 'Downloading 9.1.0…')
  await expect(button).toBeDisabled()
  expect(await strip.locator('button').last().getAttribute('data-update')).toBe('downloading')
  await expect.poll(() => colorOf(button)).toBe(grey)

  await showUpdate(electronApp, page, { kind: 'ready', version: '9.1.0' })
  await expect(button).toHaveAccessibleName('Restart to update to 9.1.0')
  await expect(button).toHaveAttribute('title', 'Restart to update to 9.1.0')
  await expect(button).toBeEnabled()
  await expect.poll(() => colorOf(button)).toBe(green)
  await button.click()
  await expect.poll(() => updateApplications(electronApp)).toEqual(['ready'])

  await showUpdate(electronApp, page, { kind: 'manual', version: '9.2.0' })
  await expect(button).toHaveAccessibleName('Download 9.2.0')
  await expect(button).toHaveAttribute('title', 'Download 9.2.0')
  await expect.poll(() => colorOf(button)).toBe(green)
  await button.click()
  await expect.poll(() => updateApplications(electronApp)).toEqual(['ready', 'manual'])

  await showUpdate(electronApp, page, { kind: 'none' })
  await expect(button).toHaveCount(0)
})
