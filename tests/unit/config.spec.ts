import { writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { launcherArguments, loadConfig, parseConfig } from '../../src/main/launchers/config'
import { type TempFolders, launcher, tempFolders } from './helpers'

const DOCUMENTED = `launchers:
  adt:
    name: AppSys Devtool        # optional label
    folder: ~/projects/devtool
    command: [pnpm, dev]
  acme:
    folder: ~/projects/acme
    command: [yarn, devtool, server]
    ports: { server: 6740, loadBalancer: 8443, dns: 5300 }
    env: { FOO: bar }
    wsl: Ubuntu
`

describe('parseConfig', () => {
  it('reads the documented configuration', () => {
    const config = parseConfig('config.yml', DOCUMENTED)
    expect(config.problems).toEqual([])
    expect(config.launchers).toEqual([
      { slug: 'adt', type: 'command', name: 'AppSys Devtool', folder: '~/projects/devtool', command: ['pnpm', 'dev'], ports: {}, env: {}, wsl: null },
      { slug: 'acme', type: 'command', name: null, folder: '~/projects/acme', command: ['yarn', 'devtool', 'server'], ports: { server: 6740, loadBalancer: 8443, dns: 5300 }, env: { FOO: 'bar' }, wsl: 'Ubuntu' }
    ])
  })

  it('reads devtool launchers: a version, a configuration folder and the Node.js running them', () => {
    const config = parseConfig('config.yml', `launchers:
  managed:
    type: devtool
    version: 1.3.1
    configFolder: ~/.config/appsys/devtool
    node: 24
    ports: { server: 6740 }
  system:
    type: devtool
    name: System Node
    version: " 2.0.0-beta.1 "
    configFolder: /etc/devtool
    node: ~/.nvm/versions/node/v24.1.0/bin/node
  login:
    type: devtool
    version: 1.0.1
    configFolder: "~"
  command:
    type: command
    folder: /x
    command: [x]
`)
    expect(config.problems).toEqual([])
    expect(config.launchers).toEqual([
      { slug: 'managed', type: 'devtool', name: null, version: '1.3.1', configFolder: '~/.config/appsys/devtool', node: '24', ports: { server: 6740 }, env: {}, wsl: null },
      { slug: 'system', type: 'devtool', name: 'System Node', version: '2.0.0-beta.1', configFolder: '/etc/devtool', node: '~/.nvm/versions/node/v24.1.0/bin/node', ports: {}, env: {}, wsl: null },
      { slug: 'login', type: 'devtool', name: null, version: '1.0.1', configFolder: '~', node: null, ports: {}, env: {}, wsl: null },
      { slug: 'command', type: 'command', name: null, folder: '/x', command: ['x'], ports: {}, env: {}, wsl: null }
    ])
  })

  it('refuses devtool launchers whose version, folder or Node.js cannot be used, and keys of the other type', () => {
    const config = parseConfig('config.yml', `launchers:
  kind:
    type: script
    folder: /x
    command: [x]
  keys:
    type: devtool
    version: 1.3.1
    configFolder: /c
    folder: /x
    command: [x]
  latest:
    type: devtool
    version: latest
    configFolder: /c
  path:
    type: devtool
    version: ../1.3.1
    configFolder: relative/folder
  short:
    type: devtool
    version: 1.3
    configFolder: /c
  old:
    type: devtool
    version: 1.3.1
    configFolder: /c
    node: 22
  relative:
    type: devtool
    version: 1.3.1
    configFolder: /c
    node: bin/node
  blank:
    type: devtool
    version: 1.3.1
    configFolder: /c
    node: ""
  home:
    type: devtool
    version: 1.3.1
    configFolder: /c
    node: "~"
  commandKeys:
    folder: /x
    command: [x]
    version: 1.3.1
`)
    expect(config.launchers).toEqual([])
    expect(config.problems.map(problem => problem.path)).toEqual([
      'launchers.kind.type',
      'launchers.keys.folder',
      'launchers.keys.command',
      'launchers.latest.version',
      'launchers.path.version',
      'launchers.path.configFolder',
      'launchers.short.version',
      'launchers.old.node',
      'launchers.relative.node',
      'launchers.blank.node',
      'launchers.home.node',
      'launchers.commandKeys.version'
    ])
  })

  it('reads an empty file as no launcher', () => {
    expect(parseConfig('config.yml', '')).toMatchObject({ editable: true, launchers: [], problems: [] })
    expect(parseConfig('config.yml', '# nothing yet\n')).toMatchObject({ editable: true, launchers: [], problems: [] })
  })

  it('reports unknown keys and wrong types by path, keeping the valid launchers', () => {
    const config = parseConfig('config.yml', `launcher: {}
launchers:
  good:
    folder: /srv
    command: [run]
  bad:
    folder: [3]
    command: run
    prots: { server: 1 }
    ports: { server: 0, http: 80 }
    env: { 1X: a, OK: [1] }
    wsl: "no spaces allowed"
  "bad key!":
    folder: /srv
    command: [run]
  empty:
`)
    expect(config.launchers.map(item => item.slug)).toEqual(['good'])
    expect(config.problems.map(problem => problem.path)).toEqual([
      'launcher',
      'launchers.bad.prots',
      'launchers.bad.folder',
      'launchers.bad.command',
      'launchers.bad.wsl',
      'launchers.bad.ports.server',
      'launchers.bad.ports.http',
      'launchers.bad.env.1X',
      'launchers.bad.env.OK',
      'launchers.bad key!',
      'launchers.empty'
    ])
  })

  it('refuses keys equal up to case, whose files would be the same on a case-insensitive disk', () => {
    const config = parseConfig('config.yml', 'launchers:\n  acme:\n    folder: /x\n    command: [x]\n  Acme:\n    folder: /y\n    command: [y]\n')
    expect(config.launchers.map(item => item.slug)).toEqual(['acme'])
    expect(config.problems.map(problem => problem.path)).toEqual(['launchers.Acme'])
  })

  it('keeps at most 100 launchers', () => {
    const many = Array.from({ length: 101 }, (_, index) => `  l${index}:\n    folder: /x\n    command: [x]\n`).join('')
    const config = parseConfig('config.yml', `launchers:\n${many}`)
    expect(config.launchers).toHaveLength(100)
    expect(config.problems).toEqual([{ path: 'launchers', message: 'at most 100 launchers: the others are ignored' }])
  })

  it('refuses a program that a shell would read as an option', () => {
    const config = parseConfig('config.yml', 'launchers:\n  a:\n    folder: /x\n    command: [-n, hi]\n')
    expect(config.launchers).toEqual([])
    expect(config.problems.map(problem => problem.path)).toEqual(['launchers.a.command'])
  })

  it('refuses ports named after properties every object has', () => {
    const config = parseConfig('config.yml', 'launchers:\n  a:\n    folder: /x\n    command: [x]\n    ports: { constructor: 5, toString: 3 }\n')
    expect(config.launchers).toEqual([])
    expect(config.problems.map(problem => problem.path)).toEqual(['launchers.a.ports.constructor', 'launchers.a.ports.toString'])
  })

  it('turns numbers and booleans of the environment into text', () => {
    const config = parseConfig('config.yml', 'launchers:\n  a:\n    folder: /x\n    command: [x]\n    env: { PORT: 80, DEBUG: true }\n')
    expect(config.launchers[0]?.env).toEqual({ PORT: '80', DEBUG: 'true' })
  })

  it('reads the values of launchers as written, numbers included, ports apart', () => {
    const config = parseConfig('config.yml', 'launchers:\n  a:\n    name: 1.10\n    folder: /x\n    command: [x, 1.0, 0x1F]\n    ports: { server: 6740 }\n    env: { V: 1.10, Z: 007, H: 0x1F, E: 1e3, B: true }\n')
    expect(config.problems).toEqual([])
    expect(config.launchers[0]).toMatchObject({ name: '1.10', command: ['x', '1.0', '0x1F'], ports: { server: 6740 }, env: { V: '1.10', Z: '007', H: '0x1F', E: '1e3', B: 'true' } })
  })

  it('keeps the launchers in the order of the file, keys made of digits included', () => {
    const launcher = '\n    folder: /x\n    command: [x]\n'
    const config = parseConfig('config.yml', `launchers:\n  a:${launcher}  10:${launcher}  b:${launcher}  2:${launcher}`)
    expect(config.launchers.map(item => item.slug)).toEqual(['a', '10', 'b', '2'])
  })

  it('reports a YAML syntax error without throwing, and marks the file not editable', () => {
    const config = parseConfig('config.yml', 'launchers:\n  a: [\n')
    expect(config.editable).toBe(false)
    expect(config.problems).toHaveLength(1)
    expect(parseConfig('config.yml', 'a: 1\na: 2\n').editable).toBe(false)
  })

  it('stops an alias bomb', () => {
    const bomb = 'a: &a [x, x, x, x, x, x, x, x, x]\nb: &b [*a, *a, *a, *a, *a, *a, *a, *a, *a]\nc: &c [*b, *b, *b, *b, *b, *b, *b, *b, *b]\nd: [*c, *c, *c, *c, *c, *c, *c, *c, *c]\n'
    expect(parseConfig('config.yml', bomb).editable).toBe(false)
  })
})

describe('loadConfig', () => {
  let folders: TempFolders

  beforeEach(() => {
    folders = tempFolders()
  })

  afterEach(() => folders.dispose())

  it('reads a missing file as an empty configuration', async () => {
    expect(await loadConfig(path.join(folders.root, 'missing.yml'))).toMatchObject({ launchers: [], problems: [], editable: true })
  })

  it('reads the file', async () => {
    const file = path.join(folders.root, 'config.yml')
    writeFileSync(file, DOCUMENTED)
    expect((await loadConfig(file)).launchers).toHaveLength(2)
  })

  it('reports a folder given as the file', async () => {
    expect((await loadConfig(folders.root)).problems).toHaveLength(1)
  })
})

describe('launcherArguments', () => {
  it('appends the ports as options, in a fixed order', () => {
    expect(launcherArguments(launcher({ command: ['yarn', 'devtool', 'server'], ports: { dns: 5300, server: 6740, loadBalancer: 8443 } }))).toEqual(['yarn', 'devtool', 'server', '--server-port', '6740', '--load-balancer-port', '8443', '--dns-port', '5300'])
    expect(launcherArguments(launcher({ command: ['pnpm', 'dev'] }))).toEqual(['pnpm', 'dev'])
  })
})
