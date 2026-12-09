import { type ElectronApplication, expect, test } from '@playwright/test'
import { type FakeDevtool, type Sandbox, appPage, assertPortsFree, createCertificate, createSandbox, devtoolPage, externalLinks, isViewShown, launchApp, recordExternalLinks, startFakeDevtool, waitFor } from '../helpers'

const PUBLIC_SERVER_PORT = 17441
const PUBLIC_UI_PORT = 17442
const FALLBACK_SERVER_PORT = 17443
const FALLBACK_UI_PORT = 17444
const BROKEN_SERVER_PORT = 17445
const BROKEN_UI_PORT = 17446
const CLOSED_PORT = 17447
const REDIRECT_SERVER_PORT = 17448
const LATE_SERVER_PORT = 17449
const LATE_UI_PORT = 17450

let sandbox: Sandbox
let app: ElectronApplication | null = null
const fakes: FakeDevtool[] = []

test.beforeEach(async () => {
  await assertPortsFree([PUBLIC_SERVER_PORT, PUBLIC_UI_PORT, FALLBACK_SERVER_PORT, FALLBACK_UI_PORT, BROKEN_SERVER_PORT, BROKEN_UI_PORT, CLOSED_PORT, REDIRECT_SERVER_PORT, LATE_SERVER_PORT, LATE_UI_PORT])
  sandbox = createSandbox()
})

test.afterEach(async () => {
  await app?.close()
  app = null
  await Promise.all(fakes.splice(0).map(async fake => fake.stop('SIGKILL')))
  sandbox.dispose()
})

test('opens the public https address of a devtool, else its address on this machine, else tells why', async () => {
  const trusted = createCertificate(sandbox.root, 'adt.e2e.test')
  const untrusted = createCertificate(sandbox.root, 'bad.e2e.test')
  const electronApp = await launchApp(sandbox, ['--host-resolver-rules=MAP *.e2e.test 127.0.0.1'])
  app = electronApp
  await recordExternalLinks(electronApp)
  await electronApp.evaluate(({ session }, fingerprint) => {
    session.fromPartition('persist:devtools').setCertificateVerifyProc((request, callback) => callback(request.certificate.fingerprint === fingerprint ? 0 : -3))
  }, trusted.fingerprint)
  const page = await appPage(electronApp)
  const tabs = page.getByRole('tab')

  const publicUrl = `https://adt.e2e.test:${PUBLIC_UI_PORT}`
  fakes.push(await startFakeDevtool(sandbox, PUBLIC_SERVER_PORT, 'public', 'Public Devtool', { url: publicUrl, tls: { port: PUBLIC_UI_PORT, certificate: trusted } }))
  await tabs.filter({ hasText: 'Public Devtool' }).click({ timeout: 15_000 })
  await waitFor(() => isViewShown(electronApp, publicUrl), 15_000, 'public address shown')
  const publicPage = devtoolPage(electronApp, publicUrl)!
  await expect(publicPage.locator('#name')).toHaveText('Public Devtool')
  expect(await publicPage.evaluate(() => Notification.permission)).toBe('granted')
  await publicPage.evaluate(() => document.getElementById('local')?.click())
  await waitFor(() => publicPage.url() === `${publicUrl}/other`, 10_000, 'navigation on the public origin kept in the view')
  await publicPage.evaluate(port => {
    location.href = `http://127.0.0.1:${port}/other`
  }, PUBLIC_SERVER_PORT)
  await waitFor(() => publicPage.url() === `http://127.0.0.1:${PUBLIC_SERVER_PORT}/other`, 10_000, 'navigation to the server kept in the view')
  await expect(tabs.filter({ hasText: 'Public Devtool' }).getByRole('img', { name: 'Shown from this machine' })).toHaveCount(0)

  fakes.push(await startFakeDevtool(sandbox, FALLBACK_SERVER_PORT, 'fallback', 'Fallback Devtool', { url: `https://bad.e2e.test:${FALLBACK_UI_PORT}`, tls: { port: FALLBACK_UI_PORT, certificate: untrusted } }))
  const fallbackTab = tabs.filter({ hasText: 'Fallback Devtool' })
  await fallbackTab.click({ timeout: 15_000 })
  await waitFor(() => isViewShown(electronApp, FALLBACK_SERVER_PORT), 15_000, 'address on this machine shown')
  await expect(fallbackTab.getByRole('img', { name: 'Shown from this machine' })).toBeVisible()
  await expect(fallbackTab).toHaveAttribute('title', /Shown from this machine: The certificate of bad\.e2e\.test:17444 is not valid/)
  expect(await devtoolPage(electronApp, FALLBACK_SERVER_PORT)!.evaluate(() => Notification.permission)).toBe('granted')

  fakes.push(await startFakeDevtool(sandbox, BROKEN_SERVER_PORT, 'broken', 'Broken Devtool', { url: `https://bad.e2e.test:${BROKEN_UI_PORT}`, localUrl: `http://127.0.0.1:${CLOSED_PORT}`, tls: { port: BROKEN_UI_PORT, certificate: untrusted } }))
  await tabs.filter({ hasText: 'Broken Devtool' }).click({ timeout: 15_000 })
  await expect(page.getByRole('status')).toContainText(`The certificate of bad.e2e.test:${BROKEN_UI_PORT} is not valid for this computer`, { timeout: 15_000 })
  await expect(page.getByRole('status')).toContainText('ERR_CONNECTION_REFUSED')

  const redirectUrl = `http://127.0.0.1:${REDIRECT_SERVER_PORT}/redirect`
  fakes.push(await startFakeDevtool(sandbox, REDIRECT_SERVER_PORT, 'redirect', 'Redirect Devtool', { url: redirectUrl, localUrl: redirectUrl }))
  await tabs.filter({ hasText: 'Redirect Devtool' }).click({ timeout: 15_000 })
  await expect(page.getByRole('status')).toContainText(`${redirectUrl} redirects to https://example.org, outside the devtool.`, { timeout: 15_000 })
  await page.waitForTimeout(11_000)
  expect(await externalLinks(electronApp)).toEqual([])
  await expect(page.getByRole('status')).toContainText('outside the devtool')

  fakes[0]!.process.kill('SIGUSR2')
  await tabs.filter({ hasText: 'Public Devtool' }).click()
  await waitFor(() => isViewShown(electronApp, PUBLIC_SERVER_PORT), 20_000, 'new address answered by the server opened')
  expect(await isViewShown(electronApp, publicUrl)).toBe(false)
})

test('goes back to the public address on its own once it answers, its warning gone', async () => {
  const trusted = createCertificate(sandbox.root, 'adt.e2e.test')
  const electronApp = await launchApp(sandbox, ['--host-resolver-rules=MAP *.e2e.test 127.0.0.1'])
  app = electronApp
  await electronApp.evaluate(({ session }, fingerprint) => {
    session.fromPartition('persist:devtools').setCertificateVerifyProc((request, callback) => callback(request.certificate.fingerprint === fingerprint ? 0 : -3))
  }, trusted.fingerprint)
  const page = await appPage(electronApp)

  const publicUrl = `https://adt.e2e.test:${LATE_UI_PORT}`
  fakes.push(await startFakeDevtool(sandbox, LATE_SERVER_PORT, 'late', 'Late Devtool', { url: publicUrl, tls: { port: LATE_UI_PORT, certificate: trusted, laterMs: 12_000 } }))
  const tab = page.getByRole('tab').filter({ hasText: 'Late Devtool' })
  await tab.click({ timeout: 15_000 })
  await waitFor(() => isViewShown(electronApp, LATE_SERVER_PORT), 15_000, 'address on this machine shown while the public one does not answer')
  await expect(tab.getByRole('img', { name: 'Shown from this machine' })).toBeVisible()

  await waitFor(() => isViewShown(electronApp, publicUrl), 40_000, 'public address shown once it answers')
  await expect(tab.getByRole('img', { name: 'Shown from this machine' })).toHaveCount(0)
  await expect(devtoolPage(electronApp, publicUrl)!.locator('#name')).toHaveText('Late Devtool')
})

test('stays on the address on this machine when the public address answers its identity but an error page', async () => {
  const trusted = createCertificate(sandbox.root, 'adt.e2e.test')
  const electronApp = await launchApp(sandbox, ['--host-resolver-rules=MAP *.e2e.test 127.0.0.1'])
  app = electronApp
  await electronApp.evaluate(({ session }, fingerprint) => {
    session.fromPartition('persist:devtools').setCertificateVerifyProc((request, callback) => callback(request.certificate.fingerprint === fingerprint ? 0 : -3))
  }, trusted.fingerprint)
  const page = await appPage(electronApp)

  const publicUrl = `https://adt.e2e.test:${LATE_UI_PORT}`
  fakes.push(await startFakeDevtool(sandbox, LATE_SERVER_PORT, 'late', 'Late Devtool', { url: publicUrl, tls: { port: LATE_UI_PORT, certificate: trusted, laterMs: 8000, pageStatus: 503 } }))
  const tab = page.getByRole('tab').filter({ hasText: 'Late Devtool' })
  await tab.click({ timeout: 15_000 })
  await waitFor(() => isViewShown(electronApp, LATE_SERVER_PORT), 15_000, 'address on this machine shown while the public one does not answer')
  await waitFor(async () => (await tab.getAttribute('title') ?? '').includes(`${publicUrl}/ answered HTTP 503.`), 40_000, 'public address opened again by a check, then left for its error page')
  await waitFor(() => isViewShown(electronApp, LATE_SERVER_PORT), 15_000, 'address on this machine shown again')
  await expect(tab.getByRole('img', { name: 'Shown from this machine' })).toBeVisible()
  expect(await isViewShown(electronApp, publicUrl)).toBe(false)
})
