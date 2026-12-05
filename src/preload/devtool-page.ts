import { contextBridge, ipcRenderer } from 'electron'
import { BADGE_CHANNEL } from '../shared/devtool-page'

/**
 * Replaces the application badge of the page, in every frame, before any script of the frame runs: the main frame
 * reports it to the application, which keeps only what the main frame of a devtool reports, and the other frames set
 * nothing.
 * @param report Hands the value given to the badge to the application, 0 when it is cleared.
 */
function replaceAppBadge (report: (value: unknown) => void): void {
  /**
   * Reports the badge of the page.
   * @param contents The number shown, absent for a plain mark.
   * @returns A promise resolved at once.
   */
  function setAppBadge (contents?: unknown): Promise<void> {
    report(typeof contents === 'number' ? contents : null)
    return Promise.resolve()
  }
  /**
   * Reports that the page cleared its badge.
   * @returns A promise resolved at once.
   */
  function clearAppBadge (): Promise<void> {
    report(0)
    return Promise.resolve()
  }
  Object.defineProperty(Navigator.prototype, 'setAppBadge', { value: setAppBadge, configurable: true, writable: true })
  Object.defineProperty(Navigator.prototype, 'clearAppBadge', { value: clearAppBadge, configurable: true, writable: true })
}

contextBridge.executeInMainWorld({
  func: replaceAppBadge,
  args: [process.isMainFrame ? (value: unknown) => ipcRenderer.send(BADGE_CHANNEL, value) : () => {}]
})
