import { readFileSync } from 'node:fs'
import path from 'node:path'
import { type ElectronApplication, expect, test } from '@playwright/test'
import { type FakeDevtool, ROOT, type Sandbox, appPage, assertPortsFree, createSandbox, devtoolPage, isViewShown, launchApp, processEnd, startApp, startFakeDevtool, waitFor } from '../helpers'

const PORT = 17471

let sandbox: Sandbox
let app: ElectronApplication | null = null
const fakes: FakeDevtool[] = []

/**
 * Tells whether the window of the application is shown.
 * @param application The application.
 * @returns True when it exists and is visible.
 */
async function windowShown (application: ElectronApplication): Promise<boolean> {
  return application.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows()[0]?.isVisible() ?? false)
}

/**
 * Tells whether the macOS dock menu lists the item opening the window.
 * @param application The application.
 * @returns True when listed, null outside macOS.
 */
async function dockItemListed (application: ElectronApplication): Promise<boolean | null> {
  return application.evaluate(({ app }) => app.dock?.getMenu()?.getMenuItemById('open')?.visible ?? null)
}

/**
 * Asks the window to close, as its close button, Cmd+W or Alt+F4 do.
 * @param application The application.
 */
async function closeWindow (application: ElectronApplication): Promise<void> {
  await application.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows()[0]?.close())
}

/**
 * Tells whether a process runs.
 * @param pid The process.
 * @returns True when it runs.
 */
function running (pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

test.beforeEach(async () => {
  await assertPortsFree([PORT])
  sandbox = createSandbox()
})

test.afterEach(async () => {
  await app?.close()
  app = null
  for (const fake of fakes.splice(0)) {
    fake.process.kill('SIGKILL')
  }
  sandbox.dispose()
})

test('closing the window hides it with its devtool pages alive, and only quitting ends the application', async () => {
  fakes.push(await startFakeDevtool(sandbox, PORT, 'alpha', 'Alpha Devtool'))
  const electronApp = await launchApp(sandbox)
  app = electronApp
  const page = await appPage(electronApp)
  await expect(page.getByRole('tab')).toHaveText(['Alpha Devtool'], { timeout: 15_000 })
  await waitFor(() => isViewShown(electronApp, PORT), 10_000, 'alpha view shown')
  await waitFor(() => windowShown(electronApp), 10_000, 'window shown')
  const mac = process.platform === 'darwin'
  await waitFor(async () => (await dockItemListed(electronApp)) === (mac ? false : null), 10_000, 'dock item hidden')
  const devtool = devtoolPage(electronApp, PORT)!
  await devtool.evaluate(() => Object.assign(window, { kept: 'state' }))
  const pid = electronApp.process().pid!

  await closeWindow(electronApp)
  await waitFor(async () => !(await windowShown(electronApp)), 10_000, 'window hidden')
  await page.waitForTimeout(1000)
  expect(running(pid)).toBe(true)
  expect(await windowShown(electronApp)).toBe(false)
  expect(await dockItemListed(electronApp)).toBe(mac ? true : null)
  expect(await devtool.evaluate(() => (window as unknown as { kept?: string }).kept)).toBe('state')

  await electronApp.evaluate(({ app }) => app.emit('activate'))
  await waitFor(() => windowShown(electronApp), 10_000, 'window shown again on activate')
  expect(await isViewShown(electronApp, PORT)).toBe(true)
  await waitFor(async () => (await dockItemListed(electronApp)) === (mac ? false : null), 10_000, 'dock item hidden again')
  expect(await devtool.evaluate(() => (window as unknown as { kept?: string }).kept)).toBe('state')
  await expect(page.getByRole('tab')).toHaveText(['Alpha Devtool'])

  if (mac) {
    await electronApp.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows()[0]?.setFullScreen(true))
    await waitFor(() => electronApp.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows()[0]?.isFullScreen() ?? false), 10_000, 'full screen')
    await electronApp.evaluate(({ Menu }) => Menu.sendActionToFirstResponder('performClose:'))
    await page.waitForTimeout(100)
    await closeWindow(electronApp)
    await waitFor(async () => !(await windowShown(electronApp)) && !(await electronApp.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows()[0]?.isFullScreen())), 10_000, 'full screen window hidden')
    await page.waitForTimeout(1500)
    expect(await windowShown(electronApp)).toBe(false)
    expect(running(pid)).toBe(true)
  } else {
    await closeWindow(electronApp)
    await waitFor(async () => !(await windowShown(electronApp)), 10_000, 'window hidden again')
  }

  expect(await processEnd(startApp(sandbox), 20_000)).toEqual({ code: 0, signal: null })
  await waitFor(() => windowShown(electronApp), 10_000, 'window shown again by a second launch')
  expect(await devtool.evaluate(() => (window as unknown as { kept?: string }).kept)).toBe('state')

  await electronApp.evaluate(({ Menu, MenuItem }) => {
    if (process.platform === 'darwin') {
      const quit = Menu.getApplicationMenu()?.items.flatMap(item => item.submenu?.items ?? []).find(item => item.role === 'quit')
      if (!quit) {
        throw new Error('no Quit item in the application menu')
      }
      setTimeout(() => Menu.sendActionToFirstResponder('terminate:'), 100)
    } else {
      const quit = new MenuItem({ role: 'quit' })
      setTimeout(() => (quit.click as (this: Electron.MenuItem) => void).call(quit), 100)
    }
  })
  const end = await processEnd(electronApp.process(), 15_000)
  app = null
  expect(end).toEqual({ code: 0, signal: null })
  expect(running(pid)).toBe(false)
  const state = JSON.parse(readFileSync(path.join(sandbox.stateHome, 'appsys', 'devtool-desktop', 'window.json'), 'utf8')) as { bounds: { width: number, height: number } | null }
  expect(state.bounds?.width).toBeGreaterThan(0)
  expect(state.bounds?.height).toBeGreaterThan(0)
})

test('quits at once when asked to at any moment of its start', async () => {
  for (let delay = 0; delay <= 1500; delay += 100) {
    const child = startApp(sandbox)
    setTimeout(() => child.kill('SIGTERM'), delay)
    const end = await processEnd(child, 15_000)
    expect([{ code: 0, signal: null }, { code: null, signal: 'SIGTERM' }], `SIGTERM ${delay} ms after the start`).toContainEqual(end)
  }
})

test('packages the tray icons at both scales', async () => {
  const electronApp = await launchApp(sandbox)
  app = electronApp
  const folder = process.env.E2E_EXECUTABLE
    ? path.join(await electronApp.evaluate(({ app }) => app.getAppPath()), 'resources', 'tray')
    : path.join(ROOT, 'resources', 'tray')
  const icons = await electronApp.evaluate(({ nativeImage }, iconFolder) => ['trayTemplate.png', 'tray-on-dark.png', 'tray-on-light.png'].map(file => {
    const image = nativeImage.createFromPath(`${iconFolder}/${file}`)
    return { file, scales: image.getScaleFactors(), size: image.getSize(), template: image.isTemplateImage() }
  }), folder)
  expect(icons).toEqual([
    { file: 'trayTemplate.png', scales: [1, 2], size: { width: 20, height: 16 }, template: process.platform === 'darwin' },
    { file: 'tray-on-dark.png', scales: [1, 2], size: { width: 16, height: 16 }, template: false },
    { file: 'tray-on-light.png', scales: [1, 2], size: { width: 16, height: 16 }, template: false }
  ])
})
