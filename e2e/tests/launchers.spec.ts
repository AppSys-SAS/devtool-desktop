import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { type ElectronApplication, expect, test } from '@playwright/test'
import { FAKE_DEVTOOL, type Sandbox, appPage, assertPortsFree, createSandbox, devtoolPage, isViewShown, launchApp, waitFor } from '../helpers'

const GAMMA_PORT = 17441

let sandbox: Sandbox
let app: ElectronApplication | null = null

/**
 * Writes the configuration of the sandbox: one launcher running the fake devtool.
 * @param folder The folder of the launcher.
 * @returns The configuration file.
 */
function writeConfig (folder: string): string {
  const file = path.join(sandbox.configHome, 'appsys', 'devtool-desktop', 'config.yml')
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, [
    '# Launchers used by the tests',
    'launchers:',
    '  gamma:',
    '    # The fake devtool',
    `    folder: ${JSON.stringify(folder)}`,
    `    command: [${JSON.stringify(process.execPath)}, ${JSON.stringify(FAKE_DEVTOOL)}, --name, gamma, --display-name, Gamma Devtool, --slow-start-if, ${JSON.stringify(path.join(folder, 'slow'))}]`,
    `    ports: { server: ${GAMMA_PORT} }`,
    '    env: { FOO: "bar baz" }',
    ''
  ].join('\n'))
  return file
}

/**
 * Reads the pid file of the launcher.
 * @returns The process group, null when the file does not exist.
 */
function launcherGroup (): number | null {
  const file = path.join(sandbox.stateHome, 'appsys', 'devtool-desktop', 'gamma.pid')
  return existsSync(file) ? Number(readFileSync(file, 'utf8').split('\n')[0]) : null
}

/**
 * Tells whether a process group runs.
 * @param group The group.
 * @returns True when one of its processes runs.
 */
function groupAlive (group: number): boolean {
  try {
    process.kill(-group, 0)
    return true
  } catch {
    return false
  }
}

let startedGroup: number | null = null

test.beforeEach(async () => {
  await assertPortsFree([GAMMA_PORT])
  sandbox = createSandbox()
})

test.afterEach(async () => {
  await app?.close()
  app = null
  for (const group of [startedGroup, launcherGroup()]) {
    if (group && groupAlive(group)) {
      process.kill(-group, 'SIGKILL')
    }
  }
  startedGroup = null
  sandbox.dispose()
})

test('starts a launcher, shows its logs and stops it from its tab', async () => {
  const folder = path.join(sandbox.root, 'project with spaces')
  mkdirSync(folder)
  const configFile = writeConfig(folder)
  const electronApp = await launchApp(sandbox)
  app = electronApp
  expect(await electronApp.evaluate(({ app: main }) => main.getPath('userData'))).toBe(path.join(sandbox.root, 'user-data'))
  const page = await appPage(electronApp)

  await page.locator('[data-start="gamma"]').click()
  await waitFor(() => launcherGroup() !== null, 10_000, 'launcher group recorded')
  const group = launcherGroup()!
  startedGroup = group
  const tabs = page.getByRole('tab')
  await expect(tabs).toHaveText(['Gamma Devtool'], { timeout: 20_000 })
  await waitFor(() => isViewShown(electronApp, GAMMA_PORT), 10_000, 'gamma view shown')

  await page.getByRole('button', { name: 'Settings' }).click()
  await page.locator('[data-logs="gamma"]').click()
  const output = page.locator('[data-logs-output]')
  await expect(output).toContainText('Gamma Devtool listening', { timeout: 10_000 })
  await expect(output).toContainText(`cwd ${folder}`)
  await expect(output).toContainText('FOO=bar baz')
  expect(await isViewShown(electronApp, GAMMA_PORT)).toBe(false)
  await page.locator('[data-close-panel]').click()
  await waitFor(() => isViewShown(electronApp, GAMMA_PORT), 10_000, 'gamma view shown again')

  await electronApp.evaluate(({ Menu }) => {
    Menu.prototype.popup = function popup (this: Electron.Menu) {
      Object.assign(globalThis, { lastMenu: this })
    }
  })
  /**
   * Opens the context menu of the tab and runs one of its actions.
   * @param action The id of the action.
   * @returns Resolves once the action is clicked.
   */
  const runTabAction = async (action: string): Promise<void> => {
    await electronApp.evaluate(() => {
      Object.assign(globalThis, { lastMenu: undefined })
    })
    await tabs.first().click({ button: 'right' })
    await waitFor(async () => (await electronApp.evaluate(() => {
      const menu = (globalThis as unknown as { lastMenu?: Electron.Menu }).lastMenu
      return menu?.items.map(item => item.label).join(',') ?? ''
    })) === 'Reload,Open in Browser,Copy URL,,Stop,Restart,Logs', 5000, 'tab menu with the launcher actions')
    await electronApp.evaluate((_electron, id) => {
      const menu = (globalThis as unknown as { lastMenu: Electron.Menu }).lastMenu
      menu.getMenuItemById(id)?.click()
    }, action)
  }

  const firstPid = await devtoolPage(electronApp, GAMMA_PORT)!.locator('#pid').textContent()
  writeFileSync(path.join(folder, 'slow'), '')
  await runTabAction('restart')
  const restartedAt = Date.now()
  await waitFor(async () => {
    expect(await tabs.count()).toBe(1)
    const pid = await devtoolPage(electronApp, GAMMA_PORT)?.locator('#pid').textContent().catch(() => null)
    return !!pid && pid !== firstPid
  }, 40_000, 'restarted devtool shown in the same tab')
  expect(Date.now() - restartedAt).toBeGreaterThan(12_000)
  rmSync(path.join(folder, 'slow'))
  const restartedGroup = launcherGroup()!
  startedGroup = restartedGroup
  expect(restartedGroup).not.toBe(group)

  await runTabAction('stop')
  await waitFor(() => !groupAlive(restartedGroup), 15_000, 'launcher group stopped')
  await waitFor(() => launcherGroup() === null, 5000, 'pid file removed')
  await expect(tabs).toHaveCount(0, { timeout: 20_000 })
  await expect(page.locator('[data-start="gamma"]')).toBeVisible()

  await page.getByRole('button', { name: 'Open settings' }).click()
  await page.locator('#launcher-gamma-name').fill('Gamma')
  await page.locator('[data-save]').click()
  await expect.poll(() => readFileSync(configFile, 'utf8'), { timeout: 10_000 }).toContain('name: Gamma')
  await expect(page.locator('[data-save]')).toBeDisabled()
  const saved = readFileSync(configFile, 'utf8')
  expect(saved).toContain('# Launchers used by the tests')
  expect(saved).toContain('# The fake devtool')
  expect(saved).toContain('name: Gamma')
})
