import { type ElectronApplication, expect, test } from '@playwright/test'
import type { DesktopApi } from '../../src/shared/api'
import { type FakeDevtool, type Sandbox, appPage, assertPortsFree, createSandbox, devtoolPage, isViewShown, launchApp, startFakeDevtool, tabStrip, waitFor } from '../helpers'

const PORT = 17481
const SCROLL_PORTS = [17482, 17483, 17484, 17485, 17486, 17487, 17488, 17489]
const REDIRECT_PORT = 17490

let sandbox: Sandbox
let app: ElectronApplication | null = null
const fakes: FakeDevtool[] = []

/**
 * Counts the entries of the history of the page whose address starts with a prefix.
 * @param application The application.
 * @param prefix The start of the address of the page.
 * @returns The number of entries, -1 when no page has that address.
 */
async function historyLength (application: ElectronApplication, prefix: string): Promise<number> {
  return application.evaluate(({ webContents }, start) => webContents.getAllWebContents().find(contents => contents.getURL().startsWith(start))?.navigationHistory.length() ?? -1, prefix)
}

test.beforeEach(async () => {
  await assertPortsFree([PORT, ...SCROLL_PORTS, REDIRECT_PORT])
  sandbox = createSandbox()
})

test.afterEach(async () => {
  await app?.close()
  app = null
  await Promise.all(fakes.splice(0).map(async fake => fake.stop('SIGKILL')))
  sandbox.dispose()
})

test('goes back and forward in the page shown, from the strip, the menu and the mouse, within its current load', async () => {
  fakes.push(await startFakeDevtool(sandbox, PORT, 'nav', 'Nav Devtool'))
  const electronApp = await launchApp(sandbox)
  app = electronApp
  const page = await appPage(electronApp)
  const strip = tabStrip(page)
  const back = strip.getByRole('button', { name: 'Back', exact: true })
  const forward = strip.getByRole('button', { name: 'Forward', exact: true })
  const settings = strip.getByRole('button', { name: 'Settings', exact: true })
  const first = `http://127.0.0.1:${PORT}/`
  const other = `${first}other`

  await waitFor(() => isViewShown(electronApp, PORT), 15_000, 'view shown')
  const devtool = devtoolPage(electronApp, PORT)!
  await expect(forward).toBeDisabled()
  await devtool.addInitScript(() => {
    history.pushState = () => undefined
  })
  await devtool.locator('#local').click()
  await waitFor(() => devtool.url() === other, 10_000, 'other page opened')
  await expect(back).toBeEnabled()

  await back.click()
  await waitFor(() => devtool.url() === first, 10_000, 'back from the strip')
  await expect(forward).toBeEnabled()
  await forward.click()
  await waitFor(() => devtool.url() === other, 10_000, 'forward from the strip')

  await electronApp.evaluate(({ Menu }) => {
    Menu.getApplicationMenu()?.getMenuItemById('back')?.click()
  })
  await waitFor(() => devtool.url() === first, 10_000, 'back from the menu')
  await electronApp.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows()[0]?.emit('app-command', {}, 'browser-forward'))
  await waitFor(() => devtool.url() === other, 10_000, 'forward from the mouse')
  await electronApp.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows()[0]?.emit('app-command', {}, 'browser-backward'))
  await waitFor(() => devtool.url() === first, 10_000, 'back from the mouse')

  await settings.click()
  await expect(back).toBeDisabled()
  await expect(forward).toBeDisabled()
  await electronApp.evaluate(({ Menu }) => {
    Menu.getApplicationMenu()?.getMenuItemById('forward')?.click()
  })
  await page.waitForTimeout(500)
  expect(devtool.url()).toBe(first)
  await settings.click()
  await expect(forward).toBeEnabled()

  const key = await strip.getByRole('tab').first().getAttribute('data-tab')
  await page.evaluate(tab => (window as unknown as { desktop: DesktopApi }).desktop.reloadTab(tab), key ?? '')
  await waitFor(async () => await historyLength(electronApp, first) === 1, 10_000, 'history of the new load only')
  await page.waitForTimeout(1000)
  expect(await historyLength(electronApp, first)).toBe(1)
  await expect(back).toBeDisabled()
  await expect(forward).toBeDisabled()

  const frame = devtool.frameLocator('iframe')
  await frame.locator('#frame-next').click()
  await expect(back).toBeEnabled()
  await back.click()
  await waitFor(() => devtool.frames().some(child => child.url() === `${first}frame`), 10_000, 'frame back on its first page')
  await expect(back).toBeDisabled()
  await expect(forward).toBeEnabled()
})

test('reloads the page shown where it is, from the strip and the menu, the last page that did not answer an error', async () => {
  fakes.push(await startFakeDevtool(sandbox, PORT, 'reload', 'Reload Devtool'))
  const electronApp = await launchApp(sandbox)
  app = electronApp
  const page = await appPage(electronApp)
  const reload = tabStrip(page).getByRole('button', { name: 'Reload', exact: true })
  const shown = `http://127.0.0.1:${PORT}/other?tab=logs`

  await waitFor(() => isViewShown(electronApp, PORT), 15_000, 'view shown')
  const devtool = devtoolPage(electronApp, PORT)!
  await devtool.addInitScript(() => {
    history.pushState = () => undefined
  })
  await devtool.evaluate(() => {
    location.href = '/other?tab=logs#end'
  })
  await waitFor(() => devtool.url() === `${shown}#end`, 10_000, 'other page opened')

  for (const reloadPage of [
    async () => reload.click(),
    async () => electronApp.evaluate(({ Menu }) => {
      Menu.getApplicationMenu()?.items.flatMap(item => item.submenu?.items ?? []).find(item => item.label === 'Reload Tab')?.click()
    })
  ]) {
    await devtool.evaluate(() => Object.assign(window, { beforeReload: true }))
    await reloadPage()
    await waitFor(async () => !await devtool.evaluate(() => 'beforeReload' in window).catch(() => true), 10_000, 'page loaded again')
    expect(devtool.url()).toBe(shown)
  }

  await devtool.evaluate(() => {
    location.href = '/missing'
  })
  await waitFor(async () => devtool.url().endsWith('/missing') && await devtool.evaluate(() => document.readyState === 'complete').catch(() => false), 10_000, 'missing page shown')
  await devtool.evaluate(() => {
    history.replaceState({}, '', '/missing-detail')
  })
  await waitFor(() => devtool.url().endsWith('/missing-detail'), 10_000, 'missing page moved within itself')
  await devtool.evaluate(() => Object.assign(window, { beforeReload: true }))
  await reload.click()
  await waitFor(async () => !await devtool.evaluate(() => 'beforeReload' in window).catch(() => true), 10_000, 'page loaded again')
  expect(devtool.url()).toBe(shown)
})

test('starts the history over when the page redirects itself while it loads', async () => {
  const root = `http://127.0.0.1:${REDIRECT_PORT}/`
  fakes.push(await startFakeDevtool(sandbox, REDIRECT_PORT, 'redirecting', 'Redirecting Devtool', { url: `${root}client-redirect` }))
  const electronApp = await launchApp(sandbox)
  app = electronApp
  const page = await appPage(electronApp)
  const strip = tabStrip(page)
  const back = strip.getByRole('button', { name: 'Back', exact: true })

  await waitFor(() => isViewShown(electronApp, REDIRECT_PORT), 15_000, 'view shown')
  const devtool = devtoolPage(electronApp, REDIRECT_PORT)!
  await waitFor(() => devtool.url() === root, 10_000, 'page redirected itself')
  await devtool.addInitScript(() => {
    history.pushState = () => undefined
  })
  await devtool.locator('#local').click()
  await expect(back).toBeEnabled()
  await devtool.evaluate(() => history.replaceState({}, '', '/client-redirect'))

  const key = await strip.getByRole('tab').first().getAttribute('data-tab')
  await page.evaluate(tab => (window as unknown as { desktop: DesktopApi }).desktop.reloadTab(tab), key ?? '')
  await waitFor(async () => await historyLength(electronApp, root) === 1, 10_000, 'history of the redirected load only')
  await page.waitForTimeout(1000)
  expect(await historyLength(electronApp, root)).toBe(1)
  expect(devtool.url()).toBe(root)
  await expect(back).toBeDisabled()
})

test('scrolls the tabs that do not fit, keeping the arrows and the settings in reach and the selected tab in view', async () => {
  for (const [index, port] of SCROLL_PORTS.entries()) {
    fakes.push(await startFakeDevtool(sandbox, port, `scroll${index + 1}`, `Scroll Devtool ${index + 1}`))
  }
  const electronApp = await launchApp(sandbox)
  app = electronApp
  await electronApp.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows()[0]?.setSize(1800, 500))
  const page = await appPage(electronApp)
  const strip = tabStrip(page)
  const tabs = page.getByRole('tab')
  const list = page.getByRole('tablist')
  const first = tabs.first()
  const last = tabs.last()
  await expect(tabs).toHaveCount(SCROLL_PORTS.length, { timeout: 30_000 })

  /**
   * Selects a tab from the main process, as a shortcut does.
   * @param tab The tab.
   */
  async function select (tab: typeof first): Promise<void> {
    const key = await tab.getAttribute('data-tab')
    await page.evaluate(selected => (window as unknown as { desktop: DesktopApi }).desktop.selectTab(selected), key ?? '')
  }

  await select(last)
  await expect(last).toBeInViewport({ ratio: 1 })
  await electronApp.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows()[0]?.setSize(700, 500))
  await expect.poll(() => list.evaluate(element => element.scrollWidth > element.clientWidth)).toBe(true)
  await expect(last).toBeInViewport({ ratio: 1 })
  for (const name of ['Back', 'Forward', 'Settings']) {
    await expect(strip.getByRole('button', { name, exact: true })).toBeInViewport({ ratio: 1 })
  }

  await select(first)
  await expect(first).toBeInViewport({ ratio: 1 })
  await expect(last).not.toBeInViewport({ ratio: 1 })
  await select(last)
  await expect(last).toBeInViewport({ ratio: 1 })

  await list.evaluate(element => {
    element.scrollLeft = 0
  })
  await tabs.first().hover()
  await page.mouse.wheel(0, 300)
  await expect.poll(() => list.evaluate(element => element.scrollLeft)).toBeGreaterThan(0)
})
