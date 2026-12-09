import os from 'node:os'
import path from 'node:path'

/**
 * Gives an XDG base folder: the variable when it holds an absolute path, else its default under the home folder.
 * @param value The value of the variable.
 * @param home The home folder.
 * @param fallback The default, relative to the home folder.
 * @returns The absolute folder.
 */
function xdgFolder (value: string | undefined, home: string, fallback: string): string {
  const folder = value?.trim()
  return folder && path.isAbsolute(folder) ? folder : path.join(home, fallback)
}

/**
 * Gives the folder listing the devtools running on this machine.
 * @param env The environment, `XDG_STATE_HOME` ignored unless absolute.
 * @param home The home folder.
 * @returns `appsys/devtool/instances` in `$XDG_STATE_HOME`, else in `~/.local/state`.
 */
export function instancesFolder (env: NodeJS.ProcessEnv = process.env, home: string = os.homedir()): string {
  return path.join(xdgFolder(env.XDG_STATE_HOME, home, '.local/state'), 'appsys', 'devtool', 'instances')
}

/**
 * Gives the folder holding the state of the application: logs and process groups of the launchers, window state.
 * @param env The environment, `XDG_STATE_HOME` ignored unless absolute.
 * @param home The home folder.
 * @returns `appsys/devtool-desktop` in `$XDG_STATE_HOME`, else in `~/.local/state`.
 */
export function stateFolder (env: NodeJS.ProcessEnv = process.env, home: string = os.homedir()): string {
  return path.join(xdgFolder(env.XDG_STATE_HOME, home, '.local/state'), 'appsys', 'devtool-desktop')
}

/**
 * Gives the data folder of the application, holding the versions of the devtool and of Node.js it installs.
 * @param env The environment, `XDG_DATA_HOME` ignored unless absolute.
 * @param home The home folder.
 * @returns `appsys/devtool-desktop` in `$XDG_DATA_HOME`, else in `~/.local/share`.
 */
export function dataFolder (env: NodeJS.ProcessEnv = process.env, home: string = os.homedir()): string {
  return path.join(xdgFolder(env.XDG_DATA_HOME, home, '.local/share'), 'appsys', 'devtool-desktop')
}

/**
 * Gives the configuration file of the application.
 * @param env The environment, `XDG_CONFIG_HOME` ignored unless absolute.
 * @param home The home folder.
 * @returns `appsys/devtool-desktop/config.yml` in `$XDG_CONFIG_HOME`, else in `~/.config`.
 */
export function configFile (env: NodeJS.ProcessEnv = process.env, home: string = os.homedir()): string {
  return path.join(xdgFolder(env.XDG_CONFIG_HOME, home, '.config'), 'appsys', 'devtool-desktop', 'config.yml')
}
