import { execFileSync } from 'node:child_process'
import path from 'node:path'

/**
 * Signs the macOS application once packed: with the code signing identity `MAC_SIGNING_IDENTITY` names, when it is
 * set, else ad hoc. Other platforms are left as they are.
 * @param {import('electron-builder').AfterPackContext} context The packing that just ended.
 */
export default function sign (context) {
  if (context.electronPlatformName !== 'darwin') {
    return
  }
  const app = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`)
  const identity = process.env.MAC_SIGNING_IDENTITY || '-'
  execFileSync('codesign', ['--force', '--deep', '--sign', identity, app], { stdio: 'inherit' })
}
