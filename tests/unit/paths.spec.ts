import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { configFile, instancesFolder, stateFolder } from '../../src/main/paths'

const STATE = path.resolve('/xdg/state')
const CONFIG = path.resolve('/xdg/config')
const HOME = path.resolve('/home/u')

describe('paths', () => {
  it('uses absolute XDG folders', () => {
    const env = { XDG_STATE_HOME: STATE, XDG_CONFIG_HOME: CONFIG }
    expect(instancesFolder(env, HOME)).toBe(path.join(STATE, 'appsys', 'devtool', 'instances'))
    expect(stateFolder(env, HOME)).toBe(path.join(STATE, 'appsys', 'devtool-desktop'))
    expect(configFile(env, HOME)).toBe(path.join(CONFIG, 'appsys', 'devtool-desktop', 'config.yml'))
  })

  it('falls back to the home folder when a variable is missing, empty or relative', () => {
    for (const value of [undefined, '', '  ', 'relative/state']) {
      const env = { XDG_STATE_HOME: value, XDG_CONFIG_HOME: value }
      expect(instancesFolder(env, HOME)).toBe(path.join(HOME, '.local', 'state', 'appsys', 'devtool', 'instances'))
      expect(stateFolder(env, HOME)).toBe(path.join(HOME, '.local', 'state', 'appsys', 'devtool-desktop'))
      expect(configFile(env, HOME)).toBe(path.join(HOME, '.config', 'appsys', 'devtool-desktop', 'config.yml'))
    }
  })

  it('trims the variables like the devtool does', () => {
    expect(instancesFolder({ XDG_STATE_HOME: ` ${STATE} ` }, HOME)).toBe(path.join(STATE, 'appsys', 'devtool', 'instances'))
  })
})
