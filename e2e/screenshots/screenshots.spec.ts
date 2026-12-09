import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { type ElectronApplication, expect, test } from '@playwright/test'
import { type FakeDevtool, type Sandbox, appPage, assertPortsFree, computedColor, createSandbox, isViewShown, launchApp, startFakeDevtool, stripBackground, tabStrip, waitFor } from '../helpers'

const OUTPUT = process.env.SCREENSHOTS_DIR ?? path.join(import.meta.dirname, '..', '..', 'test-results', 'screenshots')
const PORTS = [17451, 17452, 17453, 17454, 17455]

let sandbox: Sandbox
let app: ElectronApplication | null = null
const fakes: FakeDevtool[] = []

/**
 * Captures the content of the window: its interface with the visible devtool view drawn over it. The window buttons,
 * drawn by the system, are not part of it.
 * @param application The application.
 * @param name The file name.
 */
async function capture (application: ElectronApplication, name: string): Promise<void> {
  await new Promise(resolve => {
    setTimeout(resolve, 700)
  })
  const png = await application.evaluate(async ({ BaseWindow, nativeImage }) => {
    const window = BaseWindow.getAllWindows()[0]!
    const [appView, ...devtoolViews] = window.contentView.children as Electron.WebContentsView[]
    const base = await appView!.webContents.capturePage()
    const size = base.getSize()
    const bitmap = base.toBitmap()
    const ratio = size.width / appView!.getBounds().width
    for (const view of devtoolViews.filter(child => child.getVisible())) {
      const image = await view.webContents.capturePage()
      const pixels = image.toBitmap()
      const rowBytes = image.getSize().width * 4
      const top = Math.round(view.getBounds().y * ratio)
      for (let row = 0; row < image.getSize().height && top + row < size.height; row++) {
        pixels.copy(bitmap, (top + row) * size.width * 4, row * rowBytes, (row + 1) * rowBytes)
      }
    }
    return nativeImage.createFromBitmap(bitmap, size).toPNG().toString('base64')
  })
  writeFileSync(path.join(OUTPUT, `${name}.png`), Buffer.from(png, 'base64'))
}

/**
 * Switches the appearance of the application.
 * @param application The application.
 * @param theme The appearance.
 */
async function setTheme (application: ElectronApplication, theme: 'light' | 'dark'): Promise<void> {
  await application.evaluate(({ nativeTheme }, value) => {
    nativeTheme.themeSource = value
  }, theme)
}

test.beforeEach(async () => {
  await assertPortsFree(PORTS)
  sandbox = createSandbox()
  mkdirSync(OUTPUT, { recursive: true })
})

test.afterEach(async () => {
  await app?.close()
  app = null
  for (const fake of fakes.splice(0)) {
    fake.process.kill('SIGKILL')
  }
  sandbox.dispose()
})

test('captures the form of a new devtool and the installed versions in light and dark', async () => {
  const home = path.join(sandbox.root, 'home')
  const bin = path.join(sandbox.root, 'bin')
  const data = path.join(sandbox.root, 'data')
  mkdirSync(bin, { recursive: true })
  mkdirSync(home, { recursive: true })
  writeFileSync(path.join(bin, 'node'), `#!/bin/sh\nexec '${process.execPath}' "$@"\n`, { mode: 0o755 })
  writeFileSync(path.join(home, '.profile'), `PATH='${bin}':"$PATH"\nexport PATH\n`)
  for (const folder of ['devtools/1.3.1', 'devtools/1.2.0', 'node/v24.23.0']) {
    mkdirSync(path.join(data, 'appsys', 'devtool-desktop', folder), { recursive: true })
  }
  sandbox.env.HOME = home
  sandbox.env.XDG_DATA_HOME = data
  const configFile = path.join(sandbox.configHome, 'appsys', 'devtool-desktop', 'config.yml')
  mkdirSync(path.dirname(configFile), { recursive: true })
  writeFileSync(configFile, 'launchers:\n  devtool:\n    name: Acme Devtool\n    type: devtool\n    version: 1.3.1\n    configFolder: ~/.config/appsys/devtool\n    node: 24\n')

  const electronApp = await launchApp(sandbox)
  app = electronApp
  await electronApp.evaluate(({ net }) => {
    net.fetch = async (input: string | Request) => (typeof input === 'string' ? input : input.url) === 'https://nodejs.org/dist/index.json'
      ? new Response(JSON.stringify([{ version: 'v26.1.0', lts: 'Lambda' }, { version: 'v24.23.0', lts: 'Krypton' }]))
      : new Response(JSON.stringify({ versions: { '1.2.0': {}, '1.3.0': {}, '1.3.1': {} } }))
  })
  const page = await appPage(electronApp)
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(electronApp, theme)
    await page.locator('[data-launch]').click()
    await expect(page.locator('#launcher-devtool-2-node')).toHaveValue('26')
    await capture(electronApp, `${theme}-launch`)
    await page.locator('[data-close-panel]').click()
    await page.getByRole('button', { name: 'Settings', exact: true }).click()
    await expect(page.locator('[data-install="node:v24.23.0"]')).toContainText('Used by Acme Devtool')
    await page.locator('[data-install="devtool:1.2.0"]').scrollIntoViewIfNeeded()
    await capture(electronApp, `${theme}-installs`)
    await page.locator('[data-close-panel]').click()
  }
})

test('captures every screen in light and dark', async () => {
  const configFile = path.join(sandbox.configHome, 'appsys', 'devtool-desktop', 'config.yml')
  mkdirSync(path.dirname(configFile), { recursive: true })
  writeFileSync(configFile, [
    '# Devtools of this machine',
    'launchers:',
    '  acme:',
    '    name: Acme Devtool',
    '    folder: ~/projects/acme',
    '    command: [pnpm, dev]',
    '  billing:',
    '    name: Billing Platform With A Rather Long Name',
    '    folder: ~/projects/billing',
    '    command: [yarn, platform, server]',
    '    ports: { server: 6740, loadBalancer: 8443, dns: 5300 }',
    '    env: { FOO: bar }',
    ''
  ].join('\n'))
  mkdirSync(path.join(sandbox.stateHome, 'appsys', 'devtool-desktop'), { recursive: true })
  writeFileSync(path.join(sandbox.stateHome, 'appsys', 'devtool-desktop', 'acme.log'), [
    '\u001b[1m> acme@1.0.0 dev\u001b[0m',
    '\u001b[32m✔\u001b[0m server listening on \u001b[36mhttp://127.0.0.1:6730\u001b[0m',
    '\u001b[33mwarning\u001b[0m a configuration key is deprecated',
    '\u001b[31merror\u001b[0m could not reach the database, retrying in 5 s',
    ''
  ].join('\n'))

  const electronApp = await launchApp(sandbox)
  app = electronApp
  const page = await appPage(electronApp)
  await expect(page.locator('[data-start="acme"]')).toBeVisible()

  for (const theme of ['light', 'dark'] as const) {
    await setTheme(electronApp, theme)
    await capture(electronApp, `${theme}-empty`)
    await page.getByRole('button', { name: 'Open settings' }).click()
    await expect(page.locator('[data-launcher="billing"]')).toBeVisible()
    await capture(electronApp, `${theme}-settings`)
    await page.locator('[data-logs="acme"]').click()
    await expect(page.locator('[data-logs-output]')).toContainText('could not reach')
    await capture(electronApp, `${theme}-logs`)
    await page.locator('[data-close-panel]').click()
  }

  fakes.push(await startFakeDevtool(sandbox, PORTS[0]!, 'alpha', 'Alpha Devtool'))
  fakes.push(await startFakeDevtool(sandbox, PORTS[1]!, 'beta', 'Beta Devtool With A Long Name'))
  await expect(page.getByRole('tab')).toHaveCount(2, { timeout: 15_000 })
  await waitFor(() => isViewShown(electronApp, PORTS[0]!), 10_000, 'first view shown')
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(electronApp, theme)
    await capture(electronApp, `${theme}-tabs`)
  }

  const tinted = [
    { port: PORTS[2]!, name: 'slate', displayName: 'Slate Devtool', color: '#1e293b', capture: 'dark-devtool' },
    { port: PORTS[3]!, name: 'sand', displayName: 'Sand Devtool', color: '#f5f0e6', capture: 'light-devtool' },
    { port: PORTS[4]!, name: 'ocean', displayName: 'Ocean Devtool', color: '#3b82f6', capture: 'mid-devtool' }
  ]
  for (const devtool of tinted) {
    fakes.push(await startFakeDevtool(sandbox, devtool.port, devtool.name, devtool.displayName, undefined, { color: devtool.color }))
  }
  await expect(page.getByRole('tab')).toHaveCount(5, { timeout: 15_000 })
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(electronApp, theme)
    for (const devtool of tinted) {
      await page.getByRole('tab').filter({ hasText: devtool.displayName }).click()
      await waitFor(() => isViewShown(electronApp, devtool.port), 10_000, `${devtool.name} view shown`)
      await expect.poll(() => stripBackground(page)).toBe(computedColor(devtool.color))
      await capture(electronApp, `${theme}-tabs-${devtool.capture}`)
      await page.getByRole('tab').filter({ hasText: 'Beta Devtool' }).hover()
      await capture(electronApp, `${theme}-tabs-${devtool.capture}-hover`)
      await tabStrip(page).hover({ position: { x: 1150, y: 20 } })
    }
  }
})
