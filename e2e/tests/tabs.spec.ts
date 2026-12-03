import { type ElectronApplication, expect, test } from '@playwright/test'
import { type FakeDevtool, type Sandbox, appPage, assertPortsFree, createSandbox, devtoolPage, externalLinks, isViewShown, launchApp, recordExternalLinks, startFakeDevtool, waitFor } from '../helpers'

const ALPHA_PORT = 17431
const BETA_PORT = 17432

let sandbox: Sandbox
let app: ElectronApplication | null = null
const fakes: FakeDevtool[] = []

test.beforeEach(async () => {
  await assertPortsFree([ALPHA_PORT, BETA_PORT])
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

test('shows a tab per running devtool and keeps it across a restart', async () => {
  fakes.push(await startFakeDevtool(sandbox, ALPHA_PORT, 'alpha', 'Alpha Devtool'))
  fakes.push(await startFakeDevtool(sandbox, BETA_PORT, 'beta', 'Beta Devtool'))
  const electronApp = await launchApp(sandbox)
  app = electronApp
  await recordExternalLinks(electronApp)
  const page = await appPage(electronApp)

  const tabs = page.getByRole('tab')
  await expect(tabs).toHaveText(['Alpha Devtool', 'Beta Devtool'], { timeout: 15_000 })

  await tabs.filter({ hasText: 'Beta Devtool' }).click()
  await waitFor(() => isViewShown(electronApp, BETA_PORT), 10_000, 'beta view shown')
  expect(await isViewShown(electronApp, ALPHA_PORT)).toBe(false)
  await expect(devtoolPage(electronApp, BETA_PORT)!.locator('#name')).toHaveText('Beta Devtool')

  await tabs.filter({ hasText: 'Alpha Devtool' }).click()
  await waitFor(() => isViewShown(electronApp, ALPHA_PORT), 10_000, 'alpha view shown')
  expect(await isViewShown(electronApp, BETA_PORT)).toBe(false)
  await page.waitForTimeout(1500)
  expect(await isViewShown(electronApp, ALPHA_PORT)).toBe(true)
  await expect(tabs.first().getByRole('img', { name: 'Running' })).toBeVisible()

  const alpha = devtoolPage(electronApp, ALPHA_PORT)!
  for (const id of ['external', 'navigate', 'redirect', 'empty', 'login']) {
    await alpha.evaluate(element => document.getElementById(element)?.click(), id)
    await alpha.waitForTimeout(300)
  }
  await waitFor(async () => (await externalLinks(electronApp)).length === 4, 10_000, 'four links handed to the system')
  expect(await externalLinks(electronApp)).toEqual(['https://example.com/external', 'https://example.org/navigate', 'https://example.org/redirected', 'https://example.net/login'])
  expect(alpha.url()).toBe(`http://127.0.0.1:${ALPHA_PORT}/`)
  await page.waitForTimeout(1000)
  expect(await isViewShown(electronApp, ALPHA_PORT)).toBe(true)
  await waitFor(async () => (await electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)) === 0, 10_000, 'blank window closed')
  await alpha.evaluate(() => document.getElementById('blanks')?.click())
  await waitFor(async () => (await electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)) === 1, 10_000, 'one blank window left')
  await alpha.waitForTimeout(500)
  expect(await electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1)

  await alpha.evaluate(() => document.getElementById('local')?.click())
  await waitFor(() => alpha.url() === `http://127.0.0.1:${ALPHA_PORT}/other`, 10_000, 'same-origin navigation kept in the view')

  expect(await alpha.evaluate(() => Notification.permission)).toBe('granted')
  expect(await alpha.evaluate(() => typeof (window as unknown as { desktop?: unknown }).desktop)).toBe('undefined')
  expect(await alpha.evaluate(() => typeof (globalThis as unknown as { require?: unknown }).require)).toBe('undefined')
  expect(await page.evaluate(() => Notification.permission)).toBe('denied')

  await fakes[1]!.stop('SIGKILL')
  const killedAt = Date.now()
  await waitFor(async () => (await tabs.count()) === 1, 20_000, 'beta tab removed')
  expect(Date.now() - killedAt).toBeGreaterThan(4000)

  await fakes[0]!.stop('SIGINT')
  const newAlpha = await startFakeDevtool(sandbox, ALPHA_PORT, 'alpha', 'Alpha Devtool')
  fakes.push(newAlpha)
  await expect(devtoolPage(electronApp, ALPHA_PORT)!.locator('#pid')).toHaveText(String(newAlpha.pid), { timeout: 15_000 })
  await expect(tabs).toHaveText(['Alpha Devtool'])
})
