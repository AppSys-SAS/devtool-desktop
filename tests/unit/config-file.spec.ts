import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { LauncherDraft, SaveResult } from '../../src/shared/api'
import { parseConfig } from '../../src/main/launchers/config'
import { asDrafts, contentStamp, draftsOf, ensureConfigFile, saveLaunchers } from '../../src/main/launchers/config-file'
import { POSIX, type TempFolders, launcherDraft, tempFolders } from './helpers'

const COMMENTED = `# Devtools of this machine
launchers:
  # The main one
  adt:
    name: AppSys Devtool # shown in the empty state
    folder: ~/projects/devtool
    command: [pnpm, dev] # pnpm runs the server and the interface
    env:
      # Kept as is
      FOO: bar
  acme:
    folder: ~/projects/acme
    command: [yarn, devtool, server]
    ports: { server: 6740, loadBalancer: 8443, dns: 5300 }
`

let folders: TempFolders
let file: string

/**
 * Reads the drafts of the configuration file.
 * @returns The drafts.
 */
function drafts (): LauncherDraft[] {
  return draftsOf(parseConfig(file, readFileSync(file, 'utf8')))
}

/**
 * Saves drafts from the current content of the configuration file.
 * @param list The drafts.
 * @returns The outcome.
 */
async function save (list: LauncherDraft[]): Promise<SaveResult> {
  return saveLaunchers(file, list, contentStamp(existsSync(file) ? readFileSync(file, 'utf8') : ''))
}

beforeEach(() => {
  folders = tempFolders()
  file = path.join(folders.root, 'config', 'config.yml')
})

afterEach(() => folders.dispose())

describe('saveLaunchers', () => {
  it('changes only what the form changed, keeping every comment', async () => {
    await ensureConfigFile(file)
    writeFileSync(file, COMMENTED)
    const edited = drafts()
    edited[1] = { ...edited[1]!, name: 'Acme', ports: { server: 6741, loadBalancer: 8443 } }
    expect(await save(edited)).toEqual({ saved: true, problems: [] })
    const text = readFileSync(file, 'utf8')
    for (const comment of ['# Devtools of this machine', '# The main one', '# shown in the empty state', '# pnpm runs the server and the interface', '# Kept as is']) {
      expect(text).toContain(comment)
    }
    expect(text).toContain('name: Acme')
    expect(text).not.toContain('dns')
    expect(parseConfig(file, text).launchers[1]?.ports).toEqual({ server: 6741, loadBalancer: 8443 })
    expect(drafts()).toEqual(edited)
  })

  it('keeps numbers and booleans of the file when the form gives the same text, and ports written as text', async () => {
    await ensureConfigFile(file)
    writeFileSync(file, 'launchers:\n  adt:\n    folder: /x\n    command: [x]\n    ports: { server: "6730" }\n    env: { PORT: 3000, DEBUG: true }\n')
    expect(drafts()[0]?.ports).toEqual({ server: 6730 })
    expect((await save(drafts())).saved).toBe(true)
    const text = readFileSync(file, 'utf8')
    expect(text).toContain('PORT: 3000')
    expect(text).toContain('DEBUG: true')
    expect(parseConfig(file, text).launchers[0]?.ports).toEqual({ server: 6730 })
  })

  it('keeps values written as numbers as written, and the comment and style of a changed list', async () => {
    await ensureConfigFile(file)
    writeFileSync(file, 'launchers:\n  2:\n    folder: /x\n    command: [pnpm, dev] # runs the server\n    env: { V: 1.10 }\n  1:\n    folder: /y\n    command: [y]\n')
    const read = drafts()
    expect(read.map(draft => draft.slug)).toEqual(['2', '1'])
    expect(read[0]?.env).toEqual([{ key: 'V', value: '1.10' }])
    expect((await save([{ ...read[0]!, command: ['pnpm', 'dev', '--x'] }, read[1]!])).saved).toBe(true)
    const text = readFileSync(file, 'utf8')
    expect(text).toContain('command: [pnpm, dev, --x] # runs the server')
    expect(text).toContain('V: 1.10')
    expect(parseConfig(file, text).launchers.map(launcher => [launcher.slug, launcher.env])).toEqual([['2', { V: '1.10' }], ['1', {}]])
  })

  it('writes back every value it did not change as written, numbers included', async () => {
    await ensureConfigFile(file)
    const original = 'launchers:\n  a:\n    folder: /x\n    command: [pnpm, dev, 007, 1E3, .5, 5.]\n    ports: {server: 0x1A2B}\n    env: {A: 0x1F, B: 12345678901234567890, C: +5}\n  b:\n    folder: /y\n    command: [y]\n'
    writeFileSync(file, original)
    const read = drafts()
    expect(await save([read[0]!, { ...read[1]!, folder: '/z' }])).toEqual({ saved: true, problems: [] })
    expect(readFileSync(file, 'utf8')).toBe(original.replace('folder: /y', 'folder: /z'))
  })

  it('keeps the unchanged items of a changed list, aliases, nulls, long lines, line breaks and byte order mark', async () => {
    await ensureConfigFile(file)
    const long = `/srv/${'x'.repeat(120)}`
    const lines = [
      '\uFEFFlaunchers:',
      '  a:',
      '    name: # no name yet',
      `    folder: &f ${long}`,
      '    command:',
      '      - pnpm # runner',
      '      - 007',
      '    wsl: ~',
      '    env: {}',
      '  b:',
      '    folder: *f',
      '    command: [y]',
      ''
    ]
    writeFileSync(file, lines.join('\r\n'))
    writeFileSync(`${file}.tmp`, 'stale')
    const read = drafts()
    expect((await save([{ ...read[0]!, command: [...read[0]!.command, '--x'] }, read[1]!])).saved).toBe(true)
    const expected = [...lines.slice(0, 7), '      - --x', ...lines.slice(7)]
    expect(readFileSync(file, 'utf8')).toBe(expected.join('\r\n'))
    expect(existsSync(`${file}.tmp`)).toBe(false)
  })

  it.each([
    ['a command that is a text', 'command: run', 'command'],
    ['a command item that is a list', 'command: [x, [y]]', 'command'],
    ['variables that are a list', 'command: [x]\n    env: [A, B]', 'env'],
    ['ports that are a number', 'command: [x]\n    ports: 6730', 'ports'],
    ['a name that is a map', 'command: [x]\n    name: { a: b }', 'name'],
    ['a port that is not an integer', 'command: [x]\n    ports: {server: 6740.5, dns: 5300}', 'ports'],
    ['an unknown port', 'command: [x]\n    ports: {http: 80}', 'ports'],
    ['an empty port', 'command: [x]\n    ports: {server: ~}', 'ports']
  ])('never replaces %s, which the form cannot show', async (_label, entries, key) => {
    await ensureConfigFile(file)
    const original = `launchers:\n  a:\n    folder: /x\n    ${entries}\n`
    writeFileSync(file, original)
    const result = await save([launcherDraft({ slug: 'a', folder: '/x', command: ['x'] })])
    expect(result.saved).toBe(false)
    expect(result.problems.map(problem => problem.path)).toEqual([`launchers.a.${key}`])
    expect(readFileSync(file, 'utf8')).toBe(original)
  })

  it('keeps the items of a list found again in order, wherever items are added or removed, and keys as written', async () => {
    await ensureConfigFile(file)
    const lines = ['launchers:', '  007:', '    folder: /x', '    command:', '      - x # cx', '      - 1.0 # c1', '      - y # cy', '      - 0x1F', '']
    writeFileSync(file, lines.join('\n'))
    const [read] = drafts()
    expect((await save([{ ...read!, command: ['x', 'n', '1.0', '0x1F'] }])).saved).toBe(true)
    expect(readFileSync(file, 'utf8')).toBe([...lines.slice(0, 5), '      - n', lines[5], lines[7], ''].join('\n'))
  })

  it('keeps the nodes of the longest run of items found again, a value inserted twice included', async () => {
    await ensureConfigFile(file)
    writeFileSync(file, 'launchers:\n  a:\n    folder: /x\n    command:\n      - pnpm # ca\n      - run # cb\n      - pnpm # cc\n')
    const [read] = drafts()
    expect((await save([{ ...read!, command: ['pnpm', 'pnpm', 'run', 'pnpm'] }])).saved).toBe(true)
    expect(readFileSync(file, 'utf8')).toBe('launchers:\n  a:\n    folder: /x\n    command:\n      - pnpm # ca\n      - pnpm\n      - run # cb\n      - pnpm # cc\n')
  })

  it('keeps launchers and ports that are aliases, and texts with surrounding spaces, when the form does not change them', async () => {
    await ensureConfigFile(file)
    const original = 'launchers:\n  a: &d\n    folder: "/x "\n    command: [a]\n    ports: &p {server: 6740}\n  b: *d\n  c:\n    folder: /y\n    command: [c]\n    ports: *p\n'
    writeFileSync(file, original)
    expect((await save(drafts())).saved).toBe(true)
    expect(readFileSync(file, 'utf8')).toBe(original)
  })

  it('keeps an aliased launcher whose empty keys the form leaves empty, and follows the order of the keys of the file', async () => {
    await ensureConfigFile(file)
    const original = 'launchers:\n  a: &d\n    name:\n    folder: /x\n    command: [a]\n    env: {}\n  b: *d\n  c:\n    folder: &f /y\n    name: *f\n    command: [c]\n'
    writeFileSync(file, original)
    const read = drafts()
    expect((await save([read[0]!, read[1]!, { ...read[2]!, folder: '/z' }])).saved).toBe(true)
    expect(readFileSync(file, 'utf8')).toBe(original.replace('folder: &f /y\n    name: *f', 'folder: /z\n    name: /y'))
  })

  it('removes a blank distribution the form leaves empty, and rewrites an alias whose anchor is removed', async () => {
    await ensureConfigFile(file)
    writeFileSync(file, 'launchers:\n  a:\n    name: &n ""\n    folder: /x\n    command: [a]\n  b:\n    folder: /y\n    command: [b]\n    wsl: "  "\n    env: {X: *n}\n')
    const read = drafts()
    expect((await save([{ ...read[1]!, wsl: '' }])).saved).toBe(true)
    expect(readFileSync(file, 'utf8')).toBe('launchers:\n  b:\n    folder: /y\n    command: [b]\n    env: {X: ""}\n')
  })

  it('writes a distribution as typed, so that spaces around it are reported, not hidden', async () => {
    await ensureConfigFile(file)
    writeFileSync(file, 'launchers:\n  a:\n    folder: /x\n    command: [a]\n    wsl: "Ubuntu "\n')
    const [read] = drafts()
    expect((await save([read!])).problems.map(problem => problem.path)).toEqual(['launchers.a.wsl'])
    expect((await save([{ ...read!, wsl: 'Ubuntu' }])).saved).toBe(true)
    expect(readFileSync(file, 'utf8')).toContain('wsl: Ubuntu\n')
  })

  it('refuses to save a file that is not UTF-8, leaving it as it is', async () => {
    await ensureConfigFile(file)
    const original = Buffer.from('# lanc\xe9\nlaunchers:\n  a:\n    folder: /x\n    command: [x]\n', 'latin1')
    writeFileSync(file, original)
    const [read] = drafts()
    const result = await saveLaunchers(file, [read!], contentStamp(readFileSync(file, 'utf8')))
    expect(result).toEqual({ saved: false, problems: [{ path: '', message: 'the file is not valid UTF-8: save it as UTF-8 first' }] })
    expect(readFileSync(file).equals(original)).toBe(true)
  })

  it('writes a changed number in its plain form', async () => {
    await ensureConfigFile(file)
    writeFileSync(file, 'launchers:\n  a:\n    folder: /x\n    command: [x]\n    ports: { server: 0x1A2B, dns: 1E3 }\n')
    const [read] = drafts()
    expect((await save([{ ...read!, ports: { server: 6741, dns: 2000 } }])).saved).toBe(true)
    expect(readFileSync(file, 'utf8')).toContain('ports: {server: 6741, dns: 2000}')
  })

  it('keeps a null the form shows empty, so that a wrong value is reported instead of replaced', async () => {
    await ensureConfigFile(file)
    const original = 'launchers:\n  a:\n    folder: /x\n    command: [x]\n    env: { A: ~ }\n'
    writeFileSync(file, original)
    const result = await save(drafts())
    expect(result.saved).toBe(false)
    expect(result.problems.map(problem => problem.path)).toEqual(['launchers.a.env.A'])
    expect(readFileSync(file, 'utf8')).toBe(original)
  })

  it.each([
    ['a file that is a list', '- a\n- b\n', ''],
    ['a file that is a text', 'hello\n', ''],
    ['launchers that are a list', 'launchers: [a, b]\n', 'launchers']
  ])('never replaces %s', async (_label, original, problemPath) => {
    await ensureConfigFile(file)
    writeFileSync(file, original)
    const result = await save([launcherDraft({ slug: 'a', folder: '/x', command: ['x'] })])
    expect(result.saved).toBe(false)
    expect(result.problems.map(problem => problem.path)).toEqual([problemPath])
    expect(readFileSync(file, 'utf8')).toBe(original)
  })

  it('reports a file that cannot be read back instead of throwing', async () => {
    await ensureConfigFile(file)
    const bomb = 'x: &a [x, x, x, x, x, x, x, x, x]\ny: &b [*a, *a, *a, *a, *a, *a, *a, *a, *a]\nz: &c [*b, *b, *b, *b, *b, *b, *b, *b, *b]\nlaunchers: {}\n'
    writeFileSync(file, bomb)
    const result = await save([])
    expect(result.saved).toBe(false)
    expect(result.problems.length).toBeGreaterThan(0)
    expect(readFileSync(file, 'utf8')).toBe(bomb)
  })

  it('adds and removes launchers', async () => {
    await ensureConfigFile(file)
    writeFileSync(file, COMMENTED)
    const added = launcherDraft({ slug: 'new-one', folder: '/srv/app', command: ['npm', 'run', 'dev'], env: [{ key: 'A', value: 'b c' }] })
    expect((await save([drafts()[0]!, added])).saved).toBe(true)
    const config = parseConfig(file, readFileSync(file, 'utf8'))
    expect(config.launchers.map(item => item.slug)).toEqual(['adt', 'new-one'])
    expect(config.launchers[1]).toMatchObject({ folder: '/srv/app', command: ['npm', 'run', 'dev'], env: { A: 'b c' }, name: null })
    expect(readFileSync(file, 'utf8')).toContain('# The main one')
  })

  it('edits and removes launchers whose keys YAML would read as numbers, booleans or null', async () => {
    await ensureConfigFile(file)
    writeFileSync(file, 'launchers:\n  123: # kept\n    folder: /a\n    command: [a]\n  1e3:\n    folder: /b\n    command: [b]\n  null:\n    folder: /c\n    command: [c]\n')
    const read = drafts()
    expect(read.map(draft => draft.slug)).toEqual(['123', '1e3', 'null'])
    expect((await save([{ ...read[0]!, folder: '/z' }, read[1]!])).saved).toBe(true)
    const config = parseConfig(file, readFileSync(file, 'utf8'))
    expect(config.problems).toEqual([])
    expect(config.launchers.map(launcher => [launcher.slug, launcher.type === 'command' ? launcher.folder : null])).toEqual([['123', '/z'], ['1e3', '/b']])
    expect(readFileSync(file, 'utf8')).toContain('# kept')
  })

  it.runIf(POSIX)('keeps the permissions of the file, a new one being readable by its owner only', async () => {
    await ensureConfigFile(file)
    expect(statSync(file).mode & 0o777).toBe(0o600)
    writeFileSync(file, COMMENTED)
    chmodSync(file, 0o640)
    expect((await save([drafts()[0]!])).saved).toBe(true)
    expect(statSync(file).mode & 0o777).toBe(0o640)
  })

  it('writes nothing over a file changed since the form read it', async () => {
    await ensureConfigFile(file)
    writeFileSync(file, COMMENTED)
    const stamp = contentStamp(readFileSync(file, 'utf8'))
    const read = drafts()
    const changed = `${COMMENTED}  added:\n    folder: /srv\n    command: [run]\n`
    writeFileSync(file, changed)
    const result = await saveLaunchers(file, read, stamp)
    expect(result.saved).toBe(false)
    expect(result.problems[0]?.message).toMatch(/changed since/)
    expect(readFileSync(file, 'utf8')).toBe(changed)
  })

  it.runIf(POSIX)('writes the target of a configuration file that is a symbolic link', async () => {
    const target = path.join(folders.root, 'dotfiles', 'config.yml')
    mkdirSync(path.dirname(target), { recursive: true })
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(target, COMMENTED)
    symlinkSync(target, file)
    expect((await save([drafts()[0]!])).saved).toBe(true)
    expect(lstatSync(file).isSymbolicLink()).toBe(true)
    expect(parseConfig(target, readFileSync(target, 'utf8')).launchers.map(item => item.slug)).toEqual(['adt'])
  })

  it('removes an environment variable named after a property every object has', async () => {
    await ensureConfigFile(file)
    writeFileSync(file, 'launchers:\n  adt:\n    folder: /x\n    command: [x]\n    env: { constructor: a, KEPT: b }\n')
    const [draft] = drafts()
    expect((await save([{ ...draft!, env: [{ key: 'KEPT', value: 'b' }] }])).saved).toBe(true)
    expect(readFileSync(file, 'utf8')).not.toContain('constructor')
  })

  it('creates the file and its folder', async () => {
    const draft = launcherDraft({ slug: 'adt', name: 'Main', folder: '~/dev', command: ['pnpm', 'dev'], ports: { server: 6730 } })
    expect((await save([draft])).saved).toBe(true)
    expect(parseConfig(file, readFileSync(file, 'utf8')).launchers[0]).toMatchObject({ slug: 'adt', ports: { server: 6730 } })
  })

  it('writes nothing for an invalid form', async () => {
    await ensureConfigFile(file)
    writeFileSync(file, COMMENTED)
    const before = readFileSync(file, 'utf8')
    const cases: LauncherDraft[][] = [
      [{ ...drafts()[0]!, command: [] }],
      [{ ...drafts()[0]!, slug: 'bad key' }],
      [drafts()[0]!, drafts()[0]!],
      [{ ...drafts()[0]!, env: [{ key: 'A', value: '1' }, { key: 'A', value: '2' }] }],
      [{ ...drafts()[0]!, env: [{ key: '1A', value: '1' }] }],
      [{ ...drafts()[0]!, ports: { server: 0 } }]
    ]
    for (const invalid of cases) {
      const result = await save(invalid)
      expect(result.saved).toBe(false)
      expect(result.problems.length).toBeGreaterThan(0)
      expect(readFileSync(file, 'utf8')).toBe(before)
    }
  })

  it('refuses to edit a file whose YAML does not parse', async () => {
    await ensureConfigFile(file)
    writeFileSync(file, 'launchers:\n  adt: [\n')
    const result = await save([])
    expect(result.saved).toBe(false)
    expect(readFileSync(file, 'utf8')).toBe('launchers:\n  adt: [\n')
  })

  it('removes the keys of a launcher that the form does not edit', async () => {
    await ensureConfigFile(file)
    writeFileSync(file, 'launchers:\n  adt:\n    folder: /x\n    command: [x]\n    prots: { server: 1 }\n')
    const [draft] = drafts()
    expect((await save([draft!])).saved).toBe(true)
    expect(readFileSync(file, 'utf8')).not.toContain('prots')
  })

  it('keeps the problems of keys outside launchers', async () => {
    await ensureConfigFile(file)
    writeFileSync(file, 'other: 1\nlaunchers: {}\n')
    const result = await save([])
    expect(result).toEqual({ saved: false, problems: [{ path: 'other', message: 'unknown key: the file has only launchers' }] })
  })
})

describe('saveLaunchers with devtool launchers', () => {
  it('writes a new devtool launcher with its type, version, configuration folder and line of Node.js only', async () => {
    const added = launcherDraft({ slug: 'devtool', type: 'devtool', folder: '/kept/in/form', command: ['x'], version: '1.3.1', configFolder: ' ~/.config/appsys/devtool ', node: '24', ports: { server: 6740 } })
    expect(await save([added])).toEqual({ saved: true, problems: [] })
    expect(readFileSync(file, 'utf8')).toBe('launchers:\n  devtool:\n    type: devtool\n    version: 1.3.1\n    configFolder: ~/.config/appsys/devtool\n    node: 24\n    ports:\n      server: 6740\n')
    expect(drafts()).toEqual([launcherDraft({ slug: 'devtool', type: 'devtool', version: '1.3.1', configFolder: '~/.config/appsys/devtool', node: '24', ports: { server: 6740 } })])
  })

  it('keeps a type, a version and a line of Node.js written by hand when they do not change', async () => {
    const text = 'launchers:\n  a:\n    type: command # explicit\n    folder: /x\n    command: [x]\n  b:\n    type: devtool\n    version: "1.3.1"\n    configFolder: /c\n    node: "24"\n  c:\n    type: devtool\n    version: 1.3.1\n    configFolder: /c\n    node: 24 # managed\n'
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, text)
    expect(await save(drafts())).toEqual({ saved: true, problems: [] })
    expect(readFileSync(file, 'utf8')).toBe(text)
  })

  it('switches a launcher to the devtool, removing its folder and command and keeping its comments', async () => {
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, COMMENTED)
    const [adt, acme] = drafts()
    expect(await save([{ ...adt!, type: 'devtool', version: '1.3.1', configFolder: '/c' }, acme!])).toEqual({ saved: true, problems: [] })
    const written = readFileSync(file, 'utf8')
    expect(written).toContain('# The main one')
    expect(written).toContain('name: AppSys Devtool # shown in the empty state')
    expect(written).not.toContain('~/projects/devtool')
    expect(parseConfig(file, written).launchers[0]).toEqual({ slug: 'adt', type: 'devtool', name: 'AppSys Devtool', version: '1.3.1', configFolder: '/c', node: null, ports: {}, env: { FOO: 'bar' }, wsl: null })
  })

  it('removes the keys of the other type, empty ones included, when a launcher changes type', async () => {
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, 'launchers:\n  a:\n    type: devtool\n    version: 1.3.1\n    configFolder: /c\n    node: null\n    folder:\n')
    const [devtool] = drafts()
    expect(await save([{ ...devtool!, type: 'command', folder: '/x', command: ['x'] }])).toEqual({ saved: true, problems: [] })
    expect(readFileSync(file, 'utf8')).toBe('launchers:\n  a:\n    folder: /x\n    command:\n      - x\n')
  })

  it('refuses to replace a type the settings do not know', async () => {
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, 'launchers:\n  a:\n    type: script\n    folder: /x\n    command: [x]\n')
    const result = await save(drafts())
    expect(result.saved).toBe(false)
    expect(result.problems).toEqual([{ path: 'launchers.a.type', message: 'holds a value the settings cannot show: fix it in the file first' }])
    expect(readFileSync(file, 'utf8')).toContain('type: script')
  })

  it('refuses a devtool launcher without a valid version or Node.js', async () => {
    const result = await save([launcherDraft({ slug: 'a', type: 'devtool', version: 'latest', configFolder: '/c', node: '22' })])
    expect(result.saved).toBe(false)
    expect(result.problems.map(problem => problem.path)).toEqual(['launchers.a.version', 'launchers.a.node'])
    expect(existsSync(file)).toBe(false)
  })
})

describe('ensureConfigFile', () => {
  it('creates a commented file once, never replacing an existing one', async () => {
    await ensureConfigFile(file)
    expect(parseConfig(file, readFileSync(file, 'utf8'))).toMatchObject({ launchers: [], problems: [] })
    writeFileSync(file, COMMENTED)
    await ensureConfigFile(file)
    expect(readFileSync(file, 'utf8')).toBe(COMMENTED)
  })
})

describe('asDrafts', () => {
  it('accepts drafts and refuses anything else', () => {
    const draft = launcherDraft({ slug: 'a', folder: '/x', command: ['x'], ports: { server: 1 }, env: [{ key: 'A', value: 'b' }] })
    expect(asDrafts([draft])).toEqual([draft])
    expect(asDrafts([{ ...draft, type: 'devtool', version: '1.3.1', configFolder: '~/c' }])).toEqual([{ ...draft, type: 'devtool', version: '1.3.1', configFolder: '~/c' }])
    expect(asDrafts([{ ...draft, type: 'other' }])).toBeNull()
    expect(asDrafts([{ ...draft, version: undefined }])).toBeNull()
    expect(asDrafts([{ ...draft, configFolder: 1 }])).toBeNull()
    expect(asDrafts({})).toBeNull()
    expect(asDrafts([{ ...draft, command: 'x' }])).toBeNull()
    expect(asDrafts([{ ...draft, ports: { http: 1 } }])).toBeNull()
    expect(asDrafts([{ ...draft, env: [{ key: 1, value: 'b' }] }])).toBeNull()
    expect(asDrafts([{ ...draft, name: null }])).toBeNull()
  })
})
