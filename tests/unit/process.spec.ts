import { describe, expect, it } from 'vitest'
import { hostEnvironment } from '../../src/main/process'

const IMAGE = '/tmp/.mount_devtoolAbc'

describe('hostEnvironment', () => {
  it('removes the variables and the folders an AppImage adds, keeping the values of the person', () => {
    expect(hostEnvironment({
      APPDIR: `${IMAGE}/`,
      APPIMAGE: '/opt/devtool.AppImage',
      ARGV0: 'devtool',
      OWD: '/home/u',
      PATH: `${IMAGE}:${IMAGE}/usr/sbin:/home/u/bin:/usr/bin`,
      LD_LIBRARY_PATH: `${IMAGE}/usr/lib:/opt/lib`,
      XDG_DATA_DIRS: `${IMAGE}/usr/share/::/usr/share/gnome:/usr/local/share/:/usr/share/`,
      GSETTINGS_SCHEMA_DIR: `${IMAGE}/usr/share/glib-2.0/schemas`,
      HOME: '/home/u'
    })).toEqual({
      PATH: '/home/u/bin:/usr/bin',
      LD_LIBRARY_PATH: '/opt/lib',
      XDG_DATA_DIRS: ':/usr/share/gnome:/usr/local/share/:/usr/share/',
      HOME: '/home/u'
    })
  })

  it('removes a search path left with empty entries only', () => {
    expect(hostEnvironment({ APPDIR: IMAGE, LD_LIBRARY_PATH: `${IMAGE}/usr/lib:`, PATH: '/usr/bin' })).toEqual({ PATH: '/usr/bin' })
  })

  it('keeps folders that only start like the image', () => {
    expect(hostEnvironment({ APPDIR: IMAGE, PATH: `${IMAGE}-other/bin:${IMAGE}/bin` }).PATH).toBe(`${IMAGE}-other/bin`)
  })

  it('leaves the search paths alone outside an AppImage', () => {
    const env = { PATH: '/usr/bin', LD_LIBRARY_PATH: '/opt/lib', ELECTRON_RUN_AS_NODE: '1' }
    expect(hostEnvironment(env)).toEqual(env)
    expect(hostEnvironment({ APPDIR: '/', PATH: '/usr/bin' })).toEqual({ PATH: '/usr/bin' })
    expect(hostEnvironment({ APPDIR: 'relative', PATH: 'relative/bin:/usr/bin' })).toEqual({ PATH: 'relative/bin:/usr/bin' })
  })
})
