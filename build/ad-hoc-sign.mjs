import { execFileSync } from 'node:child_process'
import path from 'node:path'

/**
 * Signs the macOS application ad hoc once packed, so that its bundle carries a consistent signature without a
 * developer certificate. Other platforms are left as they are.
 * @param {import('electron-builder').AfterPackContext} context The packing that just ended.
 */
export default function adHocSign (context) {
  if (context.electronPlatformName !== 'darwin') {
    return
  }
  const app = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`)
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', app], { stdio: 'inherit' })
}
