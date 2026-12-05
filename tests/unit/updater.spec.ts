import { execFileSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { copyFile, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { UpdateCheckResult, UpdateInfo } from 'electron-updater'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AppUpdater, UPDATE_CHECK_INTERVAL_MS, type UpdateState, installsUpdates, updateMenuItems } from '../../src/main/updater'

/** A version found by a check. */
const FOUND: UpdateInfo = { version: '1.2.0', files: [], path: '', sha512: '', releaseDate: '' }

/** An update source answering checks as the test tells it, and recording what the updater asked. */
class FakeSource extends EventEmitter {
  autoDownload = true

  checks = 0

  installs = 0

  /** Settles the pending check. */
  private _settle: ((result: UpdateCheckResult | null) => void) | null = null

  /**
   * Starts a check that stays pending until the test settles it.
   * @returns Resolves with what the test settles it with.
   */
  async checkForUpdates (): Promise<UpdateCheckResult | null> {
    this.checks++
    return new Promise(resolve => {
      this._settle = resolve
    })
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
  }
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
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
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
})
