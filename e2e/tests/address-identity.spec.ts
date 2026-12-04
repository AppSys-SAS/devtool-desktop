import { type ElectronApplication, expect, test } from '@playwright/test'
import { type FakeDevtool, type Sandbox, appPage, assertPortsFree, createSandbox, devtoolPage, isViewShown, launchApp, startFakeDevtool, waitFor } from '../helpers'

const OTHER_SERVER_PORT = 17451
const MISLED_SERVER_PORT = 17452

let sandbox: Sandbox
let app: ElectronApplication | null = null
const fakes: FakeDevtool[] = []

test.beforeEach(async () => {
  await assertPortsFree([OTHER_SERVER_PORT, MISLED_SERVER_PORT])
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

test('opens the address on this machine of a devtool whose public address serves another devtool', async () => {
  const electronApp = await launchApp(sandbox)
  app = electronApp
  const page = await appPage(electronApp)
  const otherAddress = `http://127.0.0.1:${OTHER_SERVER_PORT}`
  fakes.push(await startFakeDevtool(sandbox, OTHER_SERVER_PORT, 'other', 'Other Devtool'))
  fakes.push(await startFakeDevtool(sandbox, MISLED_SERVER_PORT, 'misled', 'Misled Devtool', { url: otherAddress }))

  const tab = page.getByRole('tab').filter({ hasText: 'Misled Devtool' })
  await tab.click({ timeout: 15_000 })
  await waitFor(() => isViewShown(electronApp, MISLED_SERVER_PORT), 15_000, 'address on this machine shown')

  await expect(devtoolPage(electronApp, MISLED_SERVER_PORT)!.locator('#name')).toHaveText('Misled Devtool')
  await expect(tab).toHaveAttribute('title', /^Shown from this machine: http:\/\/127\.0\.0\.1:17451 does not serve this devtool\./)
})
