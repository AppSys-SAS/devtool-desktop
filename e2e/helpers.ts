import { type ChildProcess, execFileSync, spawn } from 'node:child_process'
import { X509Certificate, createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { type ElectronApplication, type Locator, type Page, _electron as electron } from '@playwright/test'

/** Root of the repository. */
export const ROOT = path.resolve(import.meta.dirname, '..')

/** Script of the fake devtool server. */
export const FAKE_DEVTOOL = path.join(ROOT, 'e2e', 'fixtures', 'fake-devtool.mjs')

/** Folders and environment of one run of the application. */
export interface Sandbox {
  root: string
  stateHome: string
  configHome: string
  env: NodeJS.ProcessEnv
  /** Removes the folders. */
  dispose: () => void
}

/**
 * Creates the folders of one run: state, configuration and browser data, all temporary.
 * @returns The sandbox.
 */
export function createSandbox (): Sandbox {
  const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'devtool-desktop-e2e-')))
  const stateHome = path.join(root, 'state')
  const configHome = path.join(root, 'config')
  const env: NodeJS.ProcessEnv = { ...process.env, XDG_STATE_HOME: stateHome, XDG_CONFIG_HOME: configHome, SHELL: '/bin/sh' }
  delete env.ELECTRON_RUN_AS_NODE
  return { root, stateHome, configHome, env, dispose: () => rmSync(root, { recursive: true, force: true }) }
}

/**
 * Waits until a condition holds.
 * @param condition The condition.
 * @param timeoutMs Longest wait.
 * @param message Error message when it never holds.
 * @returns Resolves once it holds.
 */
export async function waitFor (condition: () => boolean | Promise<boolean>, timeoutMs: number, message: string): Promise<void> {
  const end = Date.now() + timeoutMs
  while (Date.now() < end) {
    if (await condition()) {
      return
    }
    await sleep(100)
  }
  throw new Error(`Timed out: ${message}`)
}

/**
 * Checks that ports are free, so that a server left by another run cannot answer for a test.
 * @param ports The ports, on `127.0.0.1`.
 * @returns Resolves when all are free, rejects otherwise.
 */
export async function assertPortsFree (ports: number[]): Promise<void> {
  for (const port of ports) {
    await new Promise<void>((resolve, reject) => {
      const server = net.createServer()
      server.once('error', () => reject(new Error(`port ${port} is already used`)))
      server.listen(port, '127.0.0.1', () => server.close(() => resolve()))
    })
  }
}

/** A fake devtool server. */
export interface FakeDevtool {
  process: ChildProcess
  pid: number
  /** Stops the server and waits for its exit, at once when it already exited: SIGINT removes its instance file, SIGKILL leaves it. */
  stop: (signal?: NodeJS.Signals) => Promise<void>
}

/** The interface addresses of a fake devtool, and its interface served over https apart from its server. */
export interface FakeInterface {
  /** The public address it answers. */
  url: string
  /** The address on this machine it answers, its server by default. */
  localUrl?: string
  /**
   * The port of its https interface, on `127.0.0.1`, with its certificate, listening after `laterMs`, its pages
   * answering `pageStatus` when given; none by default.
   */
  tls?: { port: number, certificate: Certificate, laterMs?: number, pageStatus?: number }
}

/** The theme colors the page of a fake devtool declares. */
export interface FakeTheme {
  /** The theme color declared once the page loads. */
  color: string
  /** The theme color declared on a click of `#change-theme`. */
  next?: string
}

/** A self-signed certificate and its key. */
export interface Certificate {
  cert: string
  key: string
  /** The SHA-256 fingerprint of the certificate, as Electron gives it: `sha256/<base64>`. */
  fingerprint: string
}

/**
 * Creates a self-signed certificate for a host name, with `openssl`.
 * @param folder The folder receiving the files.
 * @param host The host name.
 * @returns The certificate.
 */
export function createCertificate (folder: string, host: string): Certificate {
  const cert = path.join(folder, `${host}.crt`)
  const key = path.join(folder, `${host}.key`)
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', `/CN=${host}`, '-addext', `subjectAltName=DNS:${host}`, '-keyout', key, '-out', cert], { stdio: 'ignore' })
  const fingerprint = createHash('sha256').update(new X509Certificate(readFileSync(cert)).raw).digest('base64')
  return { cert, key, fingerprint: `sha256/${fingerprint}` }
}

/**
 * Starts a fake devtool server, which lists itself in the instances folder of the sandbox.
 * @param sandbox The sandbox.
 * @param port The port of its server.
 * @param name Its name.
 * @param displayName Its label.
 * @param ui Its interface addresses; by default both are its server, which serves the interface.
 * @param theme The theme color its page declares, and the one `#change-theme` switches to; none by default.
 * @returns The server, once listed.
 */
export async function startFakeDevtool (sandbox: Sandbox, port: number, name: string, displayName: string, ui?: FakeInterface, theme?: FakeTheme): Promise<FakeDevtool> {
  const uiArgs = [
    ...(ui ? ['--ui-url', ui.url] : []),
    ...(ui?.localUrl ? ['--local-url', ui.localUrl] : []),
    ...(ui?.tls ? ['--ui-port', String(ui.tls.port), '--tls-cert', ui.tls.certificate.cert, '--tls-key', ui.tls.certificate.key] : []),
    ...(ui?.tls?.laterMs ? ['--ui-later', String(ui.tls.laterMs)] : []),
    ...(ui?.tls?.pageStatus ? ['--ui-page-status', String(ui.tls.pageStatus)] : []),
    ...(theme ? ['--theme-color', theme.color] : []),
    ...(theme?.next ? ['--next-theme-color', theme.next] : [])
  ]
  const child = spawn(process.execPath, [FAKE_DEVTOOL, '--port', String(port), '--name', name, '--display-name', displayName, ...uiArgs], { env: sandbox.env, stdio: 'ignore' })
  const pid = child.pid!
  const folder = path.join(sandbox.stateHome, 'appsys', 'devtool', 'instances')
  await waitFor(() => {
    try {
      return readdirSync(folder).includes(`${pid}.json`)
    } catch {
      return false
    }
  }, 10_000, `fake devtool ${name} listed`)
  return {
    process: child,
    pid,
    stop: async (signal = 'SIGINT') => {
      if (child.exitCode !== null || child.signalCode !== null) {
        return
      }
      const exited = new Promise(resolve => {
        child.once('exit', resolve)
      })
      child.kill(signal)
      await exited
    }
  }
}

/**
 * Gives the arguments starting the application in a sandbox: the build of `out` first, unless the packaged executable
 * named by `E2E_EXECUTABLE` runs.
 * @param sandbox The sandbox.
 * @param switches More command line switches, such as Chromium ones.
 * @returns The arguments.
 */
function appArguments (sandbox: Sandbox, switches: string[] = []): string[] {
  const args = [`--user-data-dir=${path.join(sandbox.root, 'user-data')}`, ...switches]
  return process.env.E2E_EXECUTABLE ? args : [path.join(ROOT, 'out', 'main', 'index.js'), ...args]
}

/**
 * Starts the application in a sandbox: the packaged executable named by `E2E_EXECUTABLE`, else the build of `out`.
 * @param sandbox The sandbox.
 * @param switches More command line switches, such as Chromium ones.
 * @returns The application.
 */
export async function launchApp (sandbox: Sandbox, switches: string[] = []): Promise<ElectronApplication> {
  const executable = process.env.E2E_EXECUTABLE
  return electron.launch({
    ...(executable ? { executablePath: executable } : {}),
    args: appArguments(sandbox, switches),
    env: sandbox.env as Record<string, string>,
    colorScheme: null
  })
}

/**
 * Starts the application in a sandbox as a person does, without driving it: the packaged executable named by
 * `E2E_EXECUTABLE`, else Electron on the build of `out`.
 * @param sandbox The sandbox.
 * @returns The process.
 */
export function startApp (sandbox: Sandbox): ChildProcess {
  const executable = process.env.E2E_EXECUTABLE ?? (createRequire(import.meta.url)('electron') as string)
  return spawn(executable, appArguments(sandbox), { env: sandbox.env, stdio: 'ignore' })
}

/**
 * Waits for a process to end, killing it when it runs too long.
 * @param child The process.
 * @param timeoutMs Longest wait, after which it gets SIGKILL.
 * @returns Its exit code and the signal that ended it, `timeout` when it was killed for running too long.
 */
export async function processEnd (child: ChildProcess, timeoutMs: number): Promise<{ code: number | null, signal: NodeJS.Signals | null } | 'timeout'> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return { code: child.exitCode, signal: child.signalCode }
  }
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    child.kill('SIGKILL')
  }, timeoutMs)
  const end = await new Promise<{ code: number | null, signal: NodeJS.Signals | null }>((resolve, reject) => {
    child.once('error', reject)
    child.once('exit', (code, signal) => resolve({ code, signal }))
  }).finally(() => clearTimeout(timer))
  return timedOut ? 'timeout' : end
}

/**
 * Replaces `shell.openExternal` in the main process by a recorder.
 * @param application The application.
 */
export async function recordExternalLinks (application: ElectronApplication): Promise<void> {
  await application.evaluate(({ shell }) => {
    const opened: string[] = []
    Object.assign(globalThis, { opened })
    shell.openExternal = async (url: string) => {
      opened.push(url)
    }
  })
}

/**
 * Replaces `dialog.showMessageBox` in the main process by a recorder giving the answers in turn, then Cancel.
 * @param application The application.
 * @param answers The answers, in the order of the questions.
 */
export async function answerDialogs (application: ElectronApplication, answers: { response: number, checkboxChecked: boolean }[]): Promise<void> {
  await application.evaluate(({ dialog }, given) => {
    const asked: { message: string, checkbox: string | null }[] = []
    Object.assign(globalThis, { asked })
    dialog.showMessageBox = async (...args: unknown[]) => {
      const options = args[args.length - 1] as { message: string, checkboxLabel?: string }
      asked.push({ message: options.message, checkbox: options.checkboxLabel ?? null })
      return given[asked.length - 1] ?? { response: 1, checkboxChecked: false }
    }
  }, answers)
}

/**
 * Lists the questions the application asked.
 * @param application The application.
 * @returns The message of each question and the label of its checkbox, null without one.
 */
export async function askedDialogs (application: ElectronApplication): Promise<{ message: string, checkbox: string | null }[]> {
  return application.evaluate(() => (globalThis as unknown as { asked: { message: string, checkbox: string | null }[] }).asked)
}

/**
 * Lists the links handed to the system.
 * @param application The application.
 * @returns The links.
 */
export async function externalLinks (application: ElectronApplication): Promise<string[]> {
  return application.evaluate(() => (globalThis as unknown as { opened: string[] }).opened)
}

/**
 * Gives the page of the window's own interface.
 * @param app The application.
 * @returns The page.
 */
export async function appPage (app: ElectronApplication): Promise<Page> {
  const end = Date.now() + 15_000
  for (;;) {
    const page = app.windows().find(window => window.url().startsWith('file:'))
    if (page) {
      await page.waitForLoadState('domcontentloaded')
      return page
    }
    if (Date.now() > end) {
      throw new Error('Timed out: window interface')
    }
    await sleep(100)
  }
}

/**
 * Writes a `#rrggbb` color the way computed styles give it.
 * @param color The color.
 * @returns Its `rgb(r, g, b)` form.
 */
export function computedColor (color: string): string {
  const value = Number.parseInt(color.slice(1), 16)
  return `rgb(${value >> 16}, ${(value >> 8) & 0xff}, ${value & 0xff})`
}

/**
 * Gives the tab strip of the window.
 * @param page The page of the window's interface.
 * @returns The strip.
 */
export function tabStrip (page: Page): Locator {
  return page.locator('header').filter({ has: page.getByRole('tablist') })
}

/**
 * Reads the computed background of the tab strip.
 * @param page The page of the window's interface.
 * @returns The background.
 */
export async function stripBackground (page: Page): Promise<string> {
  return tabStrip(page).evaluate(element => getComputedStyle(element).backgroundColor)
}

/**
 * Gives the address prefix of a devtool's interface.
 * @param target The port of a devtool serving its interface on `127.0.0.1`, or the address of its interface.
 * @returns The prefix.
 */
function interfacePrefix (target: number | string): string {
  return typeof target === 'number' ? `http://127.0.0.1:${target}` : target
}

/**
 * Gives the page of a devtool view.
 * @param app The application.
 * @param target The port of a devtool serving its interface on `127.0.0.1`, or the address of its interface.
 * @returns The page, undefined when the view does not exist.
 */
export function devtoolPage (app: ElectronApplication, target: number | string): Page | undefined {
  return app.windows().find(page => page.url().startsWith(interfacePrefix(target)))
}

/**
 * Tells whether the view of a devtool is shown in the window.
 * @param app The application.
 * @param target The port of a devtool serving its interface on `127.0.0.1`, or the address of its interface.
 * @returns True when its view is visible.
 */
export async function isViewShown (app: ElectronApplication, target: number | string): Promise<boolean> {
  return app.evaluate(({ BaseWindow }, prefix) => {
    const window = BaseWindow.getAllWindows()[0]
    return (window?.contentView.children ?? []).some(child => {
      const contents = (child as Electron.WebContentsView).webContents as Electron.WebContents | undefined
      return !!contents && contents.getURL().startsWith(prefix) && child.getVisible()
    })
  }, interfacePrefix(target))
}
