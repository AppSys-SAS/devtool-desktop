import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { type ElectronApplication, expect, test } from '@playwright/test'
import { type FakeDevtool, type Sandbox, answerDialogs, appPage, askedDialogs, assertPortsFree, createSandbox, devtoolPage, externalLinks, isViewShown, launchApp, recordExternalLinks, startFakeDevtool, waitFor } from '../helpers'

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
  await Promise.all(fakes.splice(0).map(async fake => fake.stop('SIGKILL')))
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

test('opens a link of another application once the person agrees, remembers it for the page of its devtool only, and asks nothing for a while after a refusal', async () => {
  fakes.push(await startFakeDevtool(sandbox, ALPHA_PORT, 'alpha', 'Alpha Devtool'))
  const electronApp = await launchApp(sandbox)
  app = electronApp
  await recordExternalLinks(electronApp)
  await answerDialogs(electronApp, [{ response: 0, checkboxChecked: true }, { response: 0, checkboxChecked: true }, { response: 1, checkboxChecked: true }])
  const page = await appPage(electronApp)
  await expect(page.getByRole('tab')).toHaveText(['Alpha Devtool'], { timeout: 15_000 })
  await waitFor(() => isViewShown(electronApp, ALPHA_PORT), 15_000, 'alpha view shown')
  const alpha = devtoolPage(electronApp, ALPHA_PORT)!
  await expect(alpha.locator('#name')).toHaveText('Alpha Devtool', { timeout: 15_000 })
  const click = async (id: string): Promise<void> => {
    await alpha.evaluate(element => document.getElementById(element)?.click(), id)
  }
  const clickInFrame = async (): Promise<void> => {
    await waitFor(() => alpha.frames().some(frame => frame.url().endsWith('/frame')), 10_000, 'frame loaded')
    await alpha.frames().find(frame => frame.url().endsWith('/frame'))!.evaluate(() => document.getElementById('frame-app-link')?.click())
  }

  await click('file-link')
  await click('other-app-link')
  await waitFor(async () => (await externalLinks(electronApp)).length === 1, 10_000, 'link opened once agreed')
  expect(await askedDialogs(electronApp)).toEqual([{ message: 'Alpha Devtool wants to open a other-probe: link with another application. Open it?', checkbox: 'Always open other-probe: links of Alpha Devtool' }])

  await clickInFrame()
  await waitFor(async () => (await externalLinks(electronApp)).length === 2, 10_000, 'link of the frame opened once agreed')
  expect((await askedDialogs(electronApp))[1]).toEqual({ message: 'A site shown in Alpha Devtool wants to open a other-probe: link with another application. Open it?', checkbox: null })

  await click('app-link')
  await waitFor(async () => (await askedDialogs(electronApp)).length === 3, 10_000, 'question refused')
  await click('app-link')
  await alpha.waitForTimeout(800)
  expect(await askedDialogs(electronApp)).toHaveLength(3)
  await click('other-app-link')
  await waitFor(async () => (await externalLinks(electronApp)).length === 3, 10_000, 'remembered link opened at once while asking is muted')
  expect(await externalLinks(electronApp)).toEqual(['other-probe://open', 'other-probe://from-frame', 'other-probe://open'])
  expect(await askedDialogs(electronApp)).toHaveLength(3)
  expect(alpha.url()).toBe(`http://127.0.0.1:${ALPHA_PORT}/`)

  const state = path.join(sandbox.stateHome, 'appsys', 'devtool-desktop', 'window.json')
  await waitFor(() => existsSync(state) && readFileSync(state, 'utf8').includes('other-probe'), 10_000, 'link remembered')
  const remembered = (JSON.parse(readFileSync(state, 'utf8')) as { allowedLinks: { devtool: string, scheme: string }[] }).allowedLinks
  expect(remembered).toHaveLength(1)
  expect(remembered[0]?.scheme).toBe('other-probe')
  expect(remembered[0]?.devtool).toContain('alpha')
})
