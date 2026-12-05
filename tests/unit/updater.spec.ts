import { execFileSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { copyFile, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { UpdateCheckResult, UpdateInfo } from 'electron-updater'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AppUpdater, MANUAL_CHECK_TIMEOUT_MS, UPDATE_CHECK_INTERVAL_MS, installsUpdates, updateMenuItems, updateReport } from '../../src/main/updater'
import type { UpdateState } from '../../src/shared/api'

/** A version found by a check. */
const FOUND: UpdateInfo = { version: '1.2.0', files: [], path: '', sha512: '', releaseDate: '' }

/** An update source answering checks as the test tells it, and recording what the updater asked. */
class FakeSource extends EventEmitter {
  autoDownload = true

  checks = 0

  installs = 0

  /** Settles the pending check. */
  private _settle: ((result: UpdateCheckResult | null) => void) | null = null

  /** Fails the pending check. */
  private _fail: ((error: Error) => void) | null = null

  /**
   * Starts a check that stays pending until the test settles or fails it.
   * @returns Resolves with what the test settles it with.
   */
  async checkForUpdates (): Promise<UpdateCheckResult | null> {
    this.checks++
    return new Promise((resolve, reject) => {
      this._settle = resolve
      this._fail = reject
    })
  }

  /**
   * Fails the pending check, as the source does after emitting the error.
   * @param error Why it failed.
   */
  fail (error: Error): void {
    this.emit('error', error)
    this._fail?.(error)
    this._settle = null
    this._fail = null
  }

  /**
   * Records an install.
   */
  quitAndInstall (): void {
    this.installs++
  }

  /**
   * Settles the pending check.
   * @param result What the check found, null for nothing.
   */
  settle (result: UpdateCheckResult | null = null): void {
    this._settle?.(result)
    this._settle = null
    this._fail = null
  }
}

/**
 * Gives what a check finding a version answers, its download still running.
 * @returns The result of the check.
 */
function found (): UpdateCheckResult {
  return { isUpdateAvailable: true, updateInfo: FOUND, versionInfo: FOUND, downloadPromise: new Promise(() => {}) }
}

let source: FakeSource
let states: UpdateState[]
let updater: AppUpdater

/**
 * Waits for the promises already queued to run.
 * @returns Resolves on the next turn.
 */
async function flush (): Promise<void> {
  await new Promise(resolve => {
    setImmediate(resolve)
  })
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] })
  source = new FakeSource()
  states = []
  updater = new AppUpdater(source, true, current => states.push(current.state))
})

afterEach(() => {
  updater.dispose()
  vi.useRealTimers()
})

describe('updateMenuItems', () => {
  it('lists nothing without an update, and an item for each stage of one', () => {
    const actions = { install: vi.fn(), download: vi.fn() }
    expect(updateMenuItems({ kind: 'none' }, actions)).toEqual([])
    expect(updateMenuItems({ kind: 'downloading', version: '1.2.0' }, actions)).toEqual([{ label: 'Downloading 1.2.0…', enabled: false }])

    const [ready] = updateMenuItems({ kind: 'ready', version: '1.2.0' }, actions)
    expect(ready?.label).toBe('Restart to Update (1.2.0)')
    ready?.click?.({} as Electron.MenuItem, undefined, {})
    expect(actions.install).toHaveBeenCalledTimes(1)

    const [manual] = updateMenuItems({ kind: 'manual', version: '1.2.0' }, actions)
    expect(manual?.label).toBe('Download 1.2.0')
    manual?.click?.({} as Electron.MenuItem, undefined, {})
    expect(actions.download).toHaveBeenCalledTimes(1)
  })
})

describe('updateReport', () => {
  it('tells up to date, a version being downloaded or failing, and offers to act on a version ready or to download', () => {
    expect(updateReport({ kind: 'none' }, 'Acme', '1.1.0')).toEqual({ type: 'info', message: 'Acme is up to date', detail: 'Version 1.1.0 is the latest version.', buttons: ['OK'] })
    expect(updateReport({ kind: 'downloading', version: '1.2.0' }, 'Acme', '1.1.0')).toEqual({ type: 'info', message: 'Version 1.2.0 is being downloaded', detail: 'The download button of the tab strip turns green once it can be installed.', buttons: ['OK'] })
    expect(updateReport({ kind: 'ready', version: '1.2.0' }, 'Acme', '1.1.0')).toEqual({ type: 'info', message: 'Version 1.2.0 is ready to install', detail: 'Restart Acme to update.', buttons: ['Restart', 'Later'] })
    expect(updateReport({ kind: 'manual', version: '1.2.0' }, 'Acme', '1.1.0')).toEqual({ type: 'info', message: 'Version 1.2.0 is available', detail: 'Download it from its release page.', buttons: ['Download', 'Later'] })
    expect(updateReport({ kind: 'failed', reason: 'net::ERR_INTERNET_DISCONNECTED' }, 'Acme', '1.1.0')).toEqual({ type: 'error', message: 'Acme could not check for updates', detail: 'net::ERR_INTERNET_DISCONNECTED', buttons: ['OK'] })
  })
})

describe('installsUpdates', () => {
  let folder: string

  beforeEach(async () => {
    folder = await mkdtemp(path.join(tmpdir(), 'updater-'))
  })

  afterEach(async () => {
    await rm(folder, { recursive: true, force: true })
  })

  /**
   * Writes a program standing for codesign, answering only for the requirements of the executable of the application.
   * @param requirements What it prints on its standard output, as codesign prints the requirements.
   * @param code Its exit code.
   * @returns Its path.
   */
  async function fakeCodesign (requirements: string, code: number): Promise<string> {
    const file = path.join(folder, 'codesign')
    await writeFile(file, `#!/bin/sh\n[ "$*" = "--display --requirements - /app/exe" ] || exit 9\necho 'Executable=/app/exe' >&2\nprintf '%s\\n' '${requirements}'\nexit ${code}\n`, { mode: 0o755 })
    return file
  }

  it('installs on every system but macOS, without reading a signature', async () => {
    const missing = path.join(folder, 'missing')
    expect(await installsUpdates('win32', '/app/exe', missing)).toBe(true)
    expect(await installsUpdates('linux', '/app/exe', missing)).toBe(true)
  })

  it.skipIf(process.platform === 'win32')('installs on macOS only when the designated requirement names an identity', async () => {
    const certificate = 'designated => identifier "app.appsys.devtool-desktop" and certificate leaf = H"a3d13ca302e0409defe193927e7c64b236bdf54c"'
    const developerId = 'designated => anchor apple generic and identifier "app.appsys.devtool-desktop" and certificate leaf[subject.OU] = "2BUA8C4S2C"'
    expect(await installsUpdates('darwin', '/app/exe', await fakeCodesign(certificate, 0))).toBe(true)
    expect(await installsUpdates('darwin', '/app/exe', await fakeCodesign(developerId, 0))).toBe(true)
    expect(await installsUpdates('darwin', '/app/exe', await fakeCodesign('# designated => cdhash H"0607b012784301a0e0c4e985871120af8e452b05"', 0))).toBe(false)
    expect(await installsUpdates('darwin', '/app/exe', await fakeCodesign('designated => cdhash H"0607b012784301a0e0c4e985871120af8e452b05"', 0))).toBe(false)
    expect(await installsUpdates('darwin', '/app/exe', await fakeCodesign('', 1))).toBe(false)
    expect(await installsUpdates('darwin', '/app/exe', path.join(folder, 'missing'))).toBe(false)
  })

  it.runIf(process.platform === 'darwin')('installs nothing on macOS for an executable signed ad hoc or not at all', async () => {
    const executable = path.join(folder, 'echo')
    await copyFile('/bin/echo', executable)
    execFileSync('/usr/bin/codesign', ['--remove-signature', executable])
    expect(await installsUpdates('darwin', executable)).toBe(false)
    execFileSync('/usr/bin/codesign', ['--force', '--sign', '-', executable])
    expect(await installsUpdates('darwin', executable)).toBe(false)
  })
})

describe('AppUpdater', () => {
  it('checks at start, then at each interval, never while a check runs', async () => {
    updater.start()
    expect(source.checks).toBe(1)
    vi.advanceTimersByTime(UPDATE_CHECK_INTERVAL_MS)
    expect(source.checks).toBe(1)

    source.settle()
    await flush()
    vi.advanceTimersByTime(UPDATE_CHECK_INTERVAL_MS)
    expect(source.checks).toBe(2)
  })

  it('downloads a version found, tells it ready, and installs it on demand', () => {
    expect(source.autoDownload).toBe(true)
    updater.start()
    source.emit('update-available', FOUND)
    source.emit('update-downloaded', FOUND)
    expect(states).toEqual([{ kind: 'downloading', version: '1.2.0' }, { kind: 'ready', version: '1.2.0' }])

    updater.install()
    expect(source.installs).toBe(1)
  })

  it('stops checking once a version is downloaded', async () => {
    updater.start()
    source.emit('update-available', FOUND)
    source.emit('update-downloaded', FOUND)
    source.settle({ isUpdateAvailable: true, updateInfo: FOUND, versionInfo: FOUND, downloadPromise: Promise.resolve([]) })
    await flush()
    vi.advanceTimersByTime(UPDATE_CHECK_INTERVAL_MS * 3)
    expect(source.checks).toBe(1)
  })

  it('forgets a version whose download fails, and checks again at the next interval', async () => {
    updater.start()
    source.emit('update-available', FOUND)
    source.emit('error', new Error('net::ERR_CONNECTION_RESET'))
    source.settle({ isUpdateAvailable: true, updateInfo: FOUND, versionInfo: FOUND, downloadPromise: Promise.reject(new Error('net::ERR_CONNECTION_RESET')) })
    await flush()
    expect(updater.state).toEqual({ kind: 'none' })
    vi.advanceTimersByTime(UPDATE_CHECK_INTERVAL_MS)
    expect(source.checks).toBe(2)
  })

  it('offers for download a version that fails to install', () => {
    updater.start()
    source.emit('update-available', FOUND)
    source.emit('update-downloaded', FOUND)
    source.emit('error', new Error('Code signature did not pass validation'))
    expect(updater.state).toEqual({ kind: 'manual', version: '1.2.0' })
  })

  it('offers for download, without downloading it, a version found by an application that cannot install it', () => {
    const manualSource = new FakeSource()
    const manual = new AppUpdater(manualSource, false, () => undefined)
    expect(manualSource.autoDownload).toBe(false)
    manual.start()
    manualSource.emit('update-available', FOUND)
    expect(manual.state).toEqual({ kind: 'manual', version: '1.2.0' })
    manual.dispose()
  })

  it('shows nothing for an error while no version is found, and checks again at the next interval', async () => {
    updater.start()
    source.emit('error', new Error('net::ERR_INTERNET_DISCONNECTED'))
    source.settle()
    await flush()
    expect(states).toEqual([])
    vi.advanceTimersByTime(UPDATE_CHECK_INTERVAL_MS)
    expect(source.checks).toBe(2)
  })

  it('installs nothing unless a version is ready', () => {
    updater.start()
    updater.install()
    source.emit('update-available', FOUND)
    updater.install()
    expect(source.installs).toBe(0)
  })

  it('stops checking and telling once disposed', () => {
    updater.start()
    updater.dispose()
    expect(vi.getTimerCount()).toBe(0)
    source.settle()
    vi.advanceTimersByTime(UPDATE_CHECK_INTERVAL_MS * 2)
    source.emit('update-available', FOUND)
    expect(source.checks).toBe(1)
    expect(states).toEqual([])
  })

  it('does what was offered only while the update still stands there: installs a version ready, opens the page of one to download', () => {
    const download = vi.fn()
    updater.apply(download, 'ready')
    updater.apply(download, 'manual')
    source.emit('update-available', FOUND)
    updater.apply(download, 'ready')
    updater.apply(download, 'manual')
    expect(source.installs).toBe(0)
    expect(download).not.toHaveBeenCalled()

    source.emit('update-downloaded', FOUND)
    updater.apply(download, 'manual')
    expect(download).not.toHaveBeenCalled()
    updater.apply(download, 'ready')
    expect(source.installs).toBe(1)

    source.emit('error', new Error('Code signature did not pass validation'))
    updater.apply(download, 'ready')
    expect(source.installs).toBe(1)
    updater.apply(download, 'manual')
    expect(download).toHaveBeenCalledTimes(1)
  })

  it('checks at once when asked, out of the interval, and tells up to date when nothing is found', async () => {
    updater.start()
    source.settle()
    await flush()

    const outcome = updater.checkNow()
    expect(source.checks).toBe(2)
    source.emit('update-not-available')
    source.settle({ isUpdateAvailable: false, updateInfo: FOUND, versionInfo: FOUND })
    expect(await outcome).toEqual({ kind: 'none' })
  })

  it('tells the version a check asked finds, without waiting for its download', async () => {
    const outcome = updater.checkNow()
    source.emit('update-available', FOUND)
    source.settle(found())
    expect(await outcome).toEqual({ kind: 'downloading', version: '1.2.0' })
  })

  it('joins the check running instead of asking the source again', async () => {
    updater.start()
    const outcome = updater.checkNow()
    expect(source.checks).toBe(1)
    source.emit('update-available', FOUND)
    source.settle(found())
    expect(await outcome).toEqual({ kind: 'downloading', version: '1.2.0' })
  })

  it('tells a version found already as it stands, without asking the source again', async () => {
    updater.start()
    source.emit('update-available', FOUND)
    source.settle(found())
    await flush()
    expect(await updater.checkNow()).toEqual({ kind: 'downloading', version: '1.2.0' })
    source.emit('update-downloaded', FOUND)
    expect(await updater.checkNow()).toEqual({ kind: 'ready', version: '1.2.0' })
    source.emit('error', new Error('Code signature did not pass validation'))
    expect(await updater.checkNow()).toEqual({ kind: 'manual', version: '1.2.0' })
    expect(source.checks).toBe(1)
  })

  it('tells the first line of the error of a failed check, and checks again at the next interval', async () => {
    updater.start()
    source.settle()
    await flush()

    const outcome = updater.checkNow()
    source.fail(new Error('404 Not Found\nHeaders: {"server": "github.com"}'))
    expect(await outcome).toEqual({ kind: 'failed', reason: '404 Not Found' })
    expect(updater.state).toEqual({ kind: 'none' })
    await flush()
    vi.advanceTimersByTime(UPDATE_CHECK_INTERVAL_MS)
    expect(source.checks).toBe(3)
  })

  it('stops waiting for a server that does not answer, and still takes its answer later', async () => {
    const outcome = updater.checkNow()
    vi.advanceTimersByTime(MANUAL_CHECK_TIMEOUT_MS)
    expect(await outcome).toEqual({ kind: 'failed', reason: 'The update server did not answer.' })
    expect(vi.getTimerCount()).toBe(0)

    source.emit('update-available', FOUND)
    source.settle(found())
    expect(updater.state).toEqual({ kind: 'downloading', version: '1.2.0' })
  })

  it('tells as failed a check whose version fails to download before the check ends', async () => {
    const outcome = updater.checkNow()
    source.emit('update-available', FOUND)
    source.emit('error', new Error('ZIP file not provided\nupdateInfo: {}'))
    source.settle(found())
    expect(await outcome).toEqual({ kind: 'failed', reason: 'ZIP file not provided' })
  })

  it('tells as failed a check the source did not run', async () => {
    const outcome = updater.checkNow()
    source.settle(null)
    expect(await outcome).toEqual({ kind: 'failed', reason: 'Updates are not checked in this build.' })
  })

  it('asks the source to install a version ready once, however many times asked, and again for the next version ready', () => {
    updater.start()
    source.emit('update-available', FOUND)
    source.emit('update-downloaded', FOUND)
    updater.install()
    updater.apply(() => undefined, 'ready')
    updater.install()
    expect(source.installs).toBe(1)

    source.emit('error', new Error('Code signature did not pass validation'))
    source.emit('update-downloaded', FOUND)
    updater.install()
    expect(source.installs).toBe(2)
  })

  it('asks the source nothing once disposed', async () => {
    updater.dispose()
    expect(await updater.checkNow()).toEqual({ kind: 'none' })
    expect(source.checks).toBe(0)
  })
})
