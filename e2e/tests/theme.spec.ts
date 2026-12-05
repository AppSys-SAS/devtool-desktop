import { type ElectronApplication, type Locator, type Page, expect, test } from '@playwright/test'
import { deriveChromeColors } from '../../src/main/chrome-colors'
import type { DesktopApi } from '../../src/shared/api'
import { type FakeDevtool, type Sandbox, appPage, assertPortsFree, computedColor, createSandbox, devtoolPage, isViewShown, launchApp, startFakeDevtool, stripBackground, tabStrip, waitFor } from '../helpers'

const DARK_PORT = 17461
const LIGHT_PORT = 17462
const PLAIN_PORT = 17463

const DARK = '#1e293b'
const LIGHT = '#f5f0e6'
const NEXT = '#7c2d12'

let sandbox: Sandbox
let app: ElectronApplication | null = null
const fakes: FakeDevtool[] = []

/**
 * Reads the background the tab strip has in the colors of the application.
 * @param page The page of the window's interface.
 * @returns The background.
 */
async function applicationStripBackground (page: Page): Promise<string> {
  return page.evaluate(() => {
    const probe = document.createElement('div')
    probe.className = 'bg-strip'
    document.body.append(probe)
    const background = getComputedStyle(probe).backgroundColor
    probe.remove()
    return background
  })
}

/**
 * Selects a tab while recording the strip background of every state the window receives, until the strip settles.
 * @param page The page of the window's interface.
 * @param tab The tab.
 * @param settled The computed background the strip ends on.
 * @returns The strip backgrounds of the states received after the click, null for the colors of the application.
 */
async function selectRecordingChrome (page: Page, tab: Locator, settled: string): Promise<(string | null)[]> {
  await page.evaluate(() => {
    const received: (string | null)[] = []
    const previous = (window as unknown as { stopRecording?: () => void }).stopRecording
    previous?.()
    const { desktop } = window as unknown as { desktop: DesktopApi }
    Object.assign(window, { received, stopRecording: desktop.onState(state => received.push(state.chrome?.background ?? null)) })
  })
  await tab.click()
  await expect.poll(() => stripBackground(page), { timeout: 10_000 }).toBe(settled)
  await page.waitForTimeout(500)
  return page.evaluate(() => [...(window as unknown as { received: (string | null)[] }).received])
}

test.beforeEach(async () => {
  await assertPortsFree([DARK_PORT, LIGHT_PORT, PLAIN_PORT])
  sandbox = createSandbox()
})

test.afterEach(async () => {
  await app?.close()
  app = null
  await Promise.all(fakes.splice(0).map(async fake => fake.stop('SIGKILL')))
  sandbox.dispose()
})

test('tints the tab strip with the theme color of the devtool shown, and keeps the colors of the application elsewhere', async () => {
  fakes.push(await startFakeDevtool(sandbox, PLAIN_PORT, 'plain', 'Plain Devtool'))
  const electronApp = await launchApp(sandbox)
  app = electronApp
  const page = await appPage(electronApp)
  const tabs = page.getByRole('tab')
  const darkTab = tabs.filter({ hasText: 'Dark Devtool' })
  const lightTab = tabs.filter({ hasText: 'Light Devtool' })
  const plainTab = tabs.filter({ hasText: 'Plain Devtool' })
  const application = await applicationStripBackground(page)
  await waitFor(() => isViewShown(electronApp, PLAIN_PORT), 15_000, 'plain view shown')
  await page.waitForTimeout(500)
  expect(await stripBackground(page)).toBe(application)

  fakes.push(await startFakeDevtool(sandbox, DARK_PORT, 'dark', 'Dark Devtool', undefined, { color: DARK, next: NEXT }))
  fakes.push(await startFakeDevtool(sandbox, LIGHT_PORT, 'light', 'Light Devtool', undefined, { color: LIGHT }))
  for (const tab of [darkTab, lightTab]) {
    await expect(tab.getByRole('img', { name: 'Running' })).toBeVisible({ timeout: 15_000 })
  }
  expect(await isViewShown(electronApp, DARK_PORT) || await isViewShown(electronApp, LIGHT_PORT)).toBe(false)
  for (const [tab, color] of [[darkTab, DARK], [lightTab, LIGHT]] as const) {
    await tab.click()
    await expect.poll(() => stripBackground(page), { timeout: 15_000 }).toBe(computedColor(color))
  }

  for (const [tab, port, color] of [[darkTab, DARK_PORT, DARK], [lightTab, LIGHT_PORT, LIGHT], [darkTab, DARK_PORT, DARK], [plainTab, PLAIN_PORT, null], [lightTab, LIGHT_PORT, LIGHT]] as const) {
    const received = await selectRecordingChrome(page, tab, color ? computedColor(color) : application)
    expect(await isViewShown(electronApp, port)).toBe(true)
    expect(received.length).toBeGreaterThan(0)
    expect(received.filter(background => background !== color), `strip of each state after selecting ${color}`).toEqual([])
    if (color) {
      const derived = deriveChromeColors(color)!
      await expect(tab).toHaveCSS('color', computedColor(derived.foreground))
      await expect(tab).toHaveCSS('background-color', computedColor(derived.selected))
    }
  }

  const derived = deriveChromeColors(LIGHT)!
  await darkTab.hover()
  await expect(darkTab).toHaveCSS('background-color', computedColor(derived.hover))
  await expect(darkTab).toHaveCSS('color', computedColor(derived.foreground))
  await plainTab.hover()
  await expect(darkTab).toHaveCSS('color', computedColor(derived.mutedForeground))

  await darkTab.click()
  await expect.poll(() => stripBackground(page)).toBe(computedColor(DARK))
  await devtoolPage(electronApp, DARK_PORT)!.evaluate(() => document.getElementById('change-theme')?.click())
  await expect.poll(() => stripBackground(page)).toBe(computedColor(NEXT))
  await expect(darkTab).toHaveCSS('color', computedColor(deriveChromeColors(NEXT)!.foreground))

  const settings = tabStrip(page).getByRole('button', { name: 'Settings', exact: true })
  const bodyColor = await page.evaluate(() => getComputedStyle(document.body).color)
  await settings.click()
  const panel = page.locator('main > section')
  await expect(panel).toBeVisible()
  await expect.poll(() => stripBackground(page)).toBe(application)
  await expect(panel).toHaveCSS('color', bodyColor)
  await settings.click()
  await expect.poll(() => stripBackground(page)).toBe(computedColor(NEXT))

  await fakes[1]!.stop('SIGKILL')
  await expect(tabs).toHaveCount(2, { timeout: 20_000 })
  await expect(lightTab).toHaveAttribute('aria-selected', 'true')
  await expect.poll(() => stripBackground(page)).toBe(computedColor(LIGHT))
})
