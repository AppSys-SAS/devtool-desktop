import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import type { CommandLauncherConfig, DevtoolLauncherConfig } from '../../src/main/launchers/config'
import type { LauncherDraft } from '../../src/shared/api'

/** Whether the tests run on a system with POSIX shells and process groups. */
export const POSIX = process.platform !== 'win32'

/** Temporary folders of a test. */
export interface TempFolders {
  root: string
  home: string
  state: string
  bin: string
  /** Removes the folders. */
  dispose: () => void
}

/**
 * Creates the temporary folders of a test, its home holding a `.profile` that puts its programs first on the PATH of
 * login shells, as a user profile does.
 * @returns The folders.
 */
export function tempFolders (): TempFolders {
  const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'devtool-desktop-unit-')))
  const folders = { root, home: path.join(root, 'home'), state: path.join(root, 'state'), bin: path.join(root, 'bin') }
  for (const folder of [folders.home, folders.state, folders.bin]) {
    mkdirSync(folder, { recursive: true })
  }
  writeFileSync(path.join(folders.home, '.profile'), `PATH='${folders.bin}':"$PATH"\nexport PATH\n`)
  return { ...folders, dispose: () => rmSync(root, { recursive: true, force: true }) }
}

/**
 * Writes an executable program.
 * @param file The program.
 * @param content Its content, starting with its shebang.
 * @returns The program.
 */
export function writeProgram (file: string, content: string): string {
  writeFileSync(file, content)
  chmodSync(file, 0o755)
  return file
}

/**
 * Writes a fake devtool program: it logs its arguments, folder and FOO as one JSON line to `$FAKE_LOG`, then runs
 * until SIGINT, which it ignores when `FAKE_IGNORE_INT` is set.
 * @param bin The folder of the program.
 * @param name Its name.
 * @returns The program.
 */
export function writeFakeDevtool (bin: string, name = 'fakedev'): string {
  return writeProgram(path.join(bin, name), `#!${process.execPath}
const fs = require('node:fs')
fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd(), foo: process.env.FOO ?? null, launch: process.env.DEVTOOL_DESKTOP_LAUNCH ?? null, pid: process.pid }) + '\\n')
console.log('fake started')
process.on('SIGINT', () => {
  if (process.env.FAKE_IGNORE_INT) {
    fs.appendFileSync(process.env.FAKE_LOG, 'INT ignored\\n')
    return
  }
  fs.appendFileSync(process.env.FAKE_LOG, 'INT\\n')
  process.exit(0)
})
setInterval(() => {}, 1000)
`)
}

/**
 * Writes the fake devtool that a fake npm installs: it logs, as one JSON line to `$FAKE_LOG`, its arguments, script,
 * process, the label of the node running it and the variables `v`, `nb` and `b`, then runs until SIGINT.
 * @param file The script.
 * @returns The script.
 */
export function writeFakeDevtoolScript (file: string): string {
  writeFileSync(file, `const fs = require('node:fs')
const vars = { v: process.env.v ?? null, nb: process.env.nb ?? null, b: process.env.b ?? null }
fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ devtool: process.argv.slice(2), script: process.argv[1], pid: process.pid, node: process.env.FAKE_NODE ?? null, vars }) + '\\n')
console.log('fake devtool started')
process.on('SIGINT', () => process.exit(0))
setInterval(() => {}, 1000)
`)
  return file
}

/**
 * Writes a node program running the node of the tests under a label, or one answering an old version.
 * @param file The program.
 * @param label The label the programs it runs see in `FAKE_NODE`.
 * @param version The version it answers instead of running node, none to run node.
 * @returns The program.
 */
export function writeNode (file: string, label: string, version?: string): string {
  mkdirSync(path.dirname(file), { recursive: true })
  const answer = version ? `[ "$1" = --version ] && { echo ${version}; exit 0; }\n` : ''
  return writeProgram(file, `#!/bin/sh\n${answer}FAKE_NODE=${label} exec '${process.execPath}' "$@"\n`)
}

/**
 * Writes a fake npm: it logs its arguments, its label and the label of the node first on its PATH, fails when
 * `FAKE_NPM_FAIL` is set, waits `FAKE_NPM_SLOW` seconds when set, then installs the fake devtool of `$FAKE_DEVTOOL_JS` in
 * its prefix.
 * @param file The program.
 * @param label Its label.
 * @returns The program.
 */
export function writeNpm (file: string, label = 'npm'): string {
  mkdirSync(path.dirname(file), { recursive: true })
  return writeProgram(file, `#!/bin/sh
printf '{"npm":"%s","npmLabel":"${label}","npmNode":"%s"}\\n' "$*" "$(node -e 'process.stdout.write(process.env.FAKE_NODE || "")')" >>"$FAKE_LOG"
[ -z "$FAKE_NPM_FAIL" ] || { echo "npm error fake failure" >&2; exit 1; }
[ -z "$FAKE_NPM_SLOW" ] || sleep "$FAKE_NPM_SLOW"
prefix=
while [ $# -gt 0 ]; do case $1 in --prefix) prefix=$2; shift ;; esac; shift; done
mkdir -p "$prefix/node_modules/@appsys-sas/devtool" "$prefix/node_modules/.bin"
cat "$FAKE_DEVTOOL_JS" >"$prefix/node_modules/@appsys-sas/devtool/index.js"
chmod +x "$prefix/node_modules/@appsys-sas/devtool/index.js"
ln -s ../@appsys-sas/devtool/index.js "$prefix/node_modules/.bin/devtool"
`)
}

/**
 * Builds a command launcher.
 * @param change The fields that differ from a minimal launcher.
 * @returns The launcher.
 */
export function launcher (change: Partial<CommandLauncherConfig> = {}): CommandLauncherConfig {
  return { slug: 'demo', type: 'command', name: null, folder: '/tmp', command: ['fakedev'], ports: {}, env: {}, wsl: null, ...change }
}

/**
 * Builds a devtool launcher.
 * @param change The fields that differ from a minimal launcher.
 * @returns The launcher.
 */
export function devtoolLauncher (change: Partial<DevtoolLauncherConfig> = {}): DevtoolLauncherConfig {
  return { slug: 'demo', type: 'devtool', name: null, version: '1.3.1', configFolder: '~/devtool-config', node: null, ports: {}, env: {}, wsl: null, ...change }
}

/**
 * Builds a draft of the settings form.
 * @param change The fields that differ from a minimal command launcher.
 * @returns The draft.
 */
export function launcherDraft (change: Partial<LauncherDraft> = {}): LauncherDraft {
  return { slug: 'demo', type: 'command', name: '', folder: '', command: [], version: '', configFolder: '', node: '', ports: {}, env: [], wsl: '', ...change }
}

/**
 * Waits until a condition holds.
 * @param condition The condition.
 * @param timeoutMs Longest wait.
 * @returns Resolves once it holds, rejects after the wait.
 */
export async function waitUntil (condition: () => boolean | Promise<boolean>, timeoutMs = 10_000): Promise<void> {
  const end = Date.now() + timeoutMs
  while (Date.now() < end) {
    if (await condition()) {
      return
    }
    await sleep(50)
  }
  throw new Error('condition not met in time')
}

/**
 * Tells whether a process runs.
 * @param pid The process, negative for a process group.
 * @returns True when it runs.
 */
export function alive (pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
