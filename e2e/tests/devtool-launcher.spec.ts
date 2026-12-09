import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { type ElectronApplication, expect, test } from '@playwright/test'
import type { DesktopApi } from '../../src/shared/api'
import { FAKE_DEVTOOL, type Sandbox, appPage, assertPortsFree, createSandbox, launchApp, waitFor } from '../helpers'

const PORT = 17461

let sandbox: Sandbox
let app: ElectronApplication | null = null
let home: string
let data: string
let argsLog: string

/**
 * Writes an executable program.
 * @param file The program.
 * @param content Its content.
 */
function writeProgram (file: string, content: string): void {
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, content)
  chmodSync(file, 0o755)
}

/**
 * Prepares the home of the sandbox: a login profile putting first on the PATH a node program and a fake npm, which
 * installs a devtool logging its arguments then running the fake devtool server on its server port.
 */
function prepareHome (): void {
  const bin = path.join(sandbox.root, 'bin')
  const devtool = path.join(sandbox.root, 'devtool.mjs')
  writeFileSync(devtool, `import { appendFileSync } from 'node:fs'
const args = process.argv.slice(2)
appendFileSync(${JSON.stringify(argsLog)}, JSON.stringify(args) + '\\n')
process.argv = [process.argv[0], ${JSON.stringify(FAKE_DEVTOOL)}, '--port', args[args.indexOf('--server-port') + 1], '--name', 'devtool', '--display-name', 'Fake Devtool']
await import(${JSON.stringify(pathToFileURL(FAKE_DEVTOOL).href)})
`)
  writeProgram(path.join(bin, 'node'), `#!/bin/sh\nexec '${process.execPath}' "$@"\n`)
  writeProgram(path.join(bin, 'npm'), `#!/bin/sh
echo "fake npm $*"
prefix=
while [ $# -gt 0 ]; do case $1 in --prefix) prefix=$2; shift ;; esac; shift; done
mkdir -p "$prefix/node_modules/@appsys-sas/devtool" "$prefix/node_modules/.bin"
cp '${devtool}' "$prefix/node_modules/@appsys-sas/devtool/index.mjs"
chmod +x "$prefix/node_modules/@appsys-sas/devtool/index.mjs"
ln -s ../@appsys-sas/devtool/index.mjs "$prefix/node_modules/.bin/devtool"
`)
  mkdirSync(home, { recursive: true })
  writeFileSync(path.join(home, '.profile'), `PATH='${bin}':"$PATH"\nexport PATH\n`)
}

/**
 * Answers the reads of the npm registry and of nodejs.org in the main process.
 * @param application The application.
 */
async function fakeReleases (application: ElectronApplication): Promise<void> {
  await application.evaluate(({ net }) => {
    net.fetch = async (input: string | Request) => {
      const url = typeof input === 'string' ? input : input.url
      if (url.startsWith('https://registry.npmjs.org/')) {
        return new Response(JSON.stringify({ 'dist-tags': { latest: '9.1.0' }, 'versions': { '9.0.0': {}, '9.1.0': {}, '9.2.0-beta.1': {} } }))
      }
      if (url === 'https://nodejs.org/dist/index.json') {
        return new Response(JSON.stringify([{ version: 'v26.1.0', lts: 'Lambda' }, { version: 'v24.23.0', lts: 'Krypton' }]))
      }
      return new Response('not found', { status: 404 })
    }
  })
}

/**
 * Reads the process group recorded by the launcher.
 * @returns The group, null when none is recorded.
 */
function launcherGroup (): number | null {
  const file = path.join(sandbox.stateHome, 'appsys', 'devtool-desktop', 'devtool.pid')
  return existsSync(file) ? Number(readFileSync(file, 'utf8').split('\n')[0]) : null
}

test.beforeEach(async () => {
  await assertPortsFree([PORT])
  sandbox = createSandbox()
  home = path.join(sandbox.root, 'home')
  data = path.join(sandbox.root, 'data')
  argsLog = path.join(sandbox.root, 'args.log')
  sandbox.env.HOME = home
  sandbox.env.XDG_DATA_HOME = data
  prepareHome()
})

test.afterEach(async () => {
  await app?.close()
  app = null
  const group = launcherGroup()
  if (group) {
    try {
      process.kill(-group, 'SIGKILL')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH') {
        throw error
      }
    }
  }
  sandbox.dispose()
})

test('starts a devtool picked in the form of the + button, installing its version, and stops it from its tab', async () => {
  mkdirSync(path.join(data, 'appsys', 'devtool-desktop', 'devtools', '8.0.0'), { recursive: true })
  const electronApp = await launchApp(sandbox)
  app = electronApp
  await fakeReleases(electronApp)
  const page = await appPage(electronApp)

  await page.locator('[data-launch]').click()
  const form = page.locator('[data-launch-panel]')
  await expect(form.getByRole('radio', { name: 'Devtool' })).toHaveAttribute('aria-checked', 'true')
  await expect(form.locator('#launcher-devtool-slug')).toHaveValue('devtool')
  const version = form.locator('#launcher-devtool-version')
  await expect(version).toHaveValue('9.1.0')
  await expect(version.locator('option')).toHaveText(['9.1.0 (latest)', '9.0.0', '8.0.0 (installed)'])
  await expect(form.locator('#launcher-devtool-config-folder')).toHaveValue('~/.config/appsys/devtool')
  const node = form.locator('#launcher-devtool-node')
  await expect(node).toHaveValue('26')
  await expect(node.locator('option').first()).toHaveText(`Login shell: ${process.version}, ${path.join(sandbox.root, 'bin', 'node')}`)
  await expect(form.getByPlaceholder('6730')).toHaveValue('')

  await node.selectOption('')
  await form.getByPlaceholder('6730').fill(String(PORT))
  await form.locator('[data-save-start]').click()

  const output = page.locator('[data-logs-output]')
  await expect(output).toContainText(`Installing @appsys-sas/devtool@9.1.0 in ${data}/appsys/devtool-desktop/devtools/9.1.0`, { timeout: 20_000 })
  await expect(output).toContainText('fake npm install --prefix')
  await waitFor(() => launcherGroup() !== null, 10_000, 'launcher group recorded')
  await expect(output).toContainText('Fake Devtool listening', { timeout: 20_000 })
  await expect(page.getByRole('tab')).toHaveText(['Fake Devtool'], { timeout: 20_000 })
  expect(readFileSync(argsLog, 'utf8').trim()).toBe(JSON.stringify(['--config-folder', `${home}/.config/appsys/devtool`, 'server', '--server-port', String(PORT)]))
  expect(readFileSync(path.join(sandbox.configHome, 'appsys', 'devtool-desktop', 'config.yml'), 'utf8')).toContain(`  devtool:\n    type: devtool\n    version: 9.1.0\n    configFolder: ~/.config/appsys/devtool\n    ports:\n      server: ${PORT}\n`)
  await waitFor(async () => (await page.evaluate(() => (window as unknown as { desktop: DesktopApi }).desktop.getState())).tabs[0]?.launcher === 'devtool', 10_000, 'tab attached to its launcher')

  await page.getByRole('button', { name: 'Settings' }).click()
  const installs = page.locator('[data-installs]')
  await expect(installs.locator('[data-install="devtool:9.1.0"]')).toContainText('Used by devtool')
  await installs.locator('[data-install="devtool:8.0.0"]').getByRole('button', { name: 'Remove Devtool 8.0.0' }).click()
  await expect(installs.locator('[data-install="devtool:8.0.0"]')).toHaveCount(0)
  expect(existsSync(path.join(data, 'appsys', 'devtool-desktop', 'devtools', '8.0.0'))).toBe(false)

  const group = launcherGroup()!
  await page.evaluate(() => (window as unknown as { desktop: DesktopApi }).desktop.stopLauncher('devtool'))
  await waitFor(() => {
    try {
      process.kill(-group, 0)
      return false
    } catch {
      return true
    }
  }, 15_000, 'launcher group stopped')
  await expect(page.getByRole('tab')).toHaveCount(0, { timeout: 20_000 })
})
