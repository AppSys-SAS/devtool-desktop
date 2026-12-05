import http from 'node:http'
import { type ElectronApplication, type Page, expect, test } from '@playwright/test'
import { BADGE_CHANNEL } from '../../src/shared/devtool-page'
import { type FakeDevtool, type Sandbox, appPage, assertPortsFree, createSandbox, devtoolPage, launchApp, startFakeDevtool, waitFor } from '../helpers'

const FIRST_PORT = 17471
const SECOND_PORT = 17472
const FRAME_PORT = 17473

let sandbox: Sandbox
let app: ElectronApplication | null = null
let frameServer: http.Server | null = null
const fakes: FakeDevtool[] = []

/**
 * Reads the application badge.
 * @param electronApp The application.
 * @returns The number it shows.
 */
async function badgeCount (electronApp: ElectronApplication): Promise<number> {
  return electronApp.evaluate(({ app }) => app.getBadgeCount())
}

/**
 * Sets the application badge the way a frame without the preload would, then waits for the application to put back
 * the total within a discovery round, nothing else happening meanwhile.
 * @param electronApp The application.
 * @param total The total of the waiting actions.
 */
async function expectBadgePutBack (electronApp: ElectronApplication, total: number): Promise<void> {
  await electronApp.evaluate(({ app }) => app.setBadgeCount(9))
  expect(await badgeCount(electronApp)).toBe(9)
  await expect.poll(() => badgeCount(electronApp), { timeout: 12_000 }).toBe(total)
}

/**
 * Waits for the page of a devtool to be open in its view.
 * @param electronApp The application.
 * @param port The port of the devtool.
 * @returns The page.
 */
async function openedPage (electronApp: ElectronApplication, port: number): Promise<Page> {
  await waitFor(() => !!devtoolPage(electronApp, port), 15_000, `page of the devtool on ${port}`)
  const page = devtoolPage(electronApp, port)!
  await page.waitForLoadState('load')
  return page
}

/**
 * Sets the application badge from the main frame of a devtool page.
 * @param page The page.
 * @param value The value given to the badge, null to clear it.
 */
async function setBadge (page: Page, value: unknown): Promise<void> {
  await page.evaluate(async given => {
    await (given === null ? navigator.clearAppBadge() : navigator.setAppBadge(given as number))
  }, value)
}

test.beforeEach(async () => {
  await assertPortsFree([FIRST_PORT, SECOND_PORT, FRAME_PORT])
  sandbox = createSandbox()
  frameServer = http.createServer((_request, response) => {
    response.setHeader('content-type', 'text/html')
    response.end('<!doctype html><title>frame</title><script>navigator.setAppBadge(62); navigator.clearAppBadge(); navigator.setAppBadge(62); document.title = "published"</script>')
  })
  const server = frameServer
  await new Promise<void>(resolve => {
    server.listen(FRAME_PORT, '127.0.0.1', resolve)
  })
})

test.afterEach(async () => {
  await app?.close()
  app = null
  for (const fake of fakes.splice(0)) {
    fake.process.kill('SIGKILL')
  }
  const server = frameServer
  frameServer = null
  if (server) {
    server.closeAllConnections()
    await new Promise(resolve => {
      server.close(resolve)
    })
  }
  sandbox.dispose()
})

test('counts the waiting actions the main frame of each devtool publishes, on its tab and in total on the application badge', async () => {
  fakes.push(await startFakeDevtool(sandbox, FIRST_PORT, 'first', 'First Devtool'))
  const electronApp = await launchApp(sandbox)
  app = electronApp
  const window = await appPage(electronApp)
  const firstTab = window.getByRole('tab').filter({ hasText: 'First Devtool' })
  const firstPill = firstTab.locator('[data-waiting]')
  const badgeShown = process.platform !== 'win32'
  const first = await openedPage(electronApp, FIRST_PORT)
  await expect(firstTab.getByRole('img', { name: 'Running' })).toBeVisible({ timeout: 15_000 })
  await expect(firstPill).toHaveCount(0)

  await setBadge(first, 3)
  await expect(firstPill).toHaveText('3')
  await expect(firstPill).toHaveAccessibleName('3 actions waiting')
  if (badgeShown) {
    expect(await badgeCount(electronApp)).toBe(3)
  }

  await electronApp.evaluate(({ webContents }, { prefix, channel }) => {
    const contents = webContents.getAllWebContents().find(item => item.getURL().startsWith(prefix))!
    const reports: string[] = []
    Object.assign(globalThis, { frameBadgeReports: reports })
    contents.on('ipc-message', (event, name) => {
      if (name === channel && event.senderFrame !== contents.mainFrame) {
        reports.push(event.senderFrame?.url ?? 'gone')
      }
    })
  }, { prefix: `http://127.0.0.1:${FIRST_PORT}`, channel: BADGE_CHANNEL })
  await first.evaluate(port => {
    const frame = document.createElement('iframe')
    frame.id = 'foreign'
    frame.src = `http://127.0.0.1:${port}/`
    document.body.append(frame)
  }, FRAME_PORT)
  await expect.poll(() => first.frames().some(frame => frame.url().startsWith(`http://127.0.0.1:${FRAME_PORT}/`))).toBe(true)
  const foreign = first.frames().find(frame => frame.url().startsWith(`http://127.0.0.1:${FRAME_PORT}/`))!
  await expect.poll(() => foreign.title()).toBe('published')
  expect(await electronApp.evaluate(() => (globalThis as unknown as { frameBadgeReports: string[] }).frameBadgeReports)).toEqual([])
  for (const invalid of [-1, 1.5, '4', undefined]) {
    await setBadge(first, invalid)
  }
  await first.waitForTimeout(300)
  await expect(firstPill).toHaveText('3')
  if (badgeShown) {
    expect(await badgeCount(electronApp)).toBe(3)
    await expectBadgePutBack(electronApp, 3)
  }

  fakes.push(await startFakeDevtool(sandbox, SECOND_PORT, 'second', 'Second Devtool'))
  const secondTab = window.getByRole('tab').filter({ hasText: 'Second Devtool' })
  const second = await openedPage(electronApp, SECOND_PORT)
  await expect(secondTab.getByRole('img', { name: 'Running' })).toBeVisible({ timeout: 15_000 })
  await setBadge(second, 1)
  await expect(secondTab.locator('[data-waiting]')).toHaveAccessibleName('1 action waiting')
  if (badgeShown) {
    await expect.poll(() => badgeCount(electronApp)).toBe(4)
  }

  await fakes[1]!.stop()
  await expect(secondTab).toHaveCount(0, { timeout: 15_000 })
  if (badgeShown) {
    await expect.poll(() => badgeCount(electronApp)).toBe(3)
  }

  await first.reload()
  await first.waitForLoadState('load')
  await expect(firstPill).toHaveCount(0)
  if (badgeShown) {
    await expect.poll(() => badgeCount(electronApp)).toBe(0)
  }

  await setBadge(first, 2)
  await expect(firstPill).toHaveText('2')
  await setBadge(first, null)
  await expect(firstPill).toHaveCount(0)
  if (badgeShown) {
    await expect.poll(() => badgeCount(electronApp)).toBe(0)
    await expectBadgePutBack(electronApp, 0)
  }
})

test('asks for the attention of the person once when actions keep growing while the window is not focused', async () => {
  fakes.push(await startFakeDevtool(sandbox, FIRST_PORT, 'first', 'First Devtool'))
  const electronApp = await launchApp(sandbox)
  app = electronApp
  const window = await appPage(electronApp)
  const firstPill = window.getByRole('tab').filter({ hasText: 'First Devtool' }).locator('[data-waiting]')
  const first = await openedPage(electronApp, FIRST_PORT)
  await electronApp.evaluate(({ app: application, BaseWindow }) => {
    const requests: string[] = []
    Object.assign(globalThis, { attentionRequests: requests })
    const main = BaseWindow.getAllWindows()[0]!
    main.isFocused = () => false
    main.flashFrame = flag => {
      if (flag) {
        requests.push('flash')
      }
    }
    if (application.dock) {
      application.dock.bounce = () => {
        requests.push('bounce')
        return 1
      }
    }
  })
  for (const count of [1, 2, 3]) {
    await setBadge(first, count)
    await expect(firstPill).toHaveText(String(count))
  }
  expect(await electronApp.evaluate(() => (globalThis as unknown as { attentionRequests: string[] }).attentionRequests)).toHaveLength(1)
})
