import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { WindowState, parseWindowState } from '../../src/main/window-state'
import { type TempFolders, tempFolders } from './helpers'

describe('parseWindowState', () => {
  it('keeps the valid parts of the file', () => {
    const vscode = { devtool: 'local|acme|6730', scheme: 'vscode' }
    expect(parseWindowState(JSON.stringify({ bounds: { x: 10, y: 20, width: 900, height: 600 }, maximized: true, order: ['a', 'b', 'a', 3], selected: 'b', allowedLinks: [vscode, vscode, { devtool: 'local|acme|6730', scheme: 'jetbrains' }] }))).toEqual({
      bounds: { x: 10, y: 20, width: 900, height: 600 },
      maximized: true,
      order: ['a', 'b'],
      selected: 'b',
      allowedLinks: [vscode, { devtool: 'local|acme|6730', scheme: 'jetbrains' }]
    })
  })

  it('gives the default state for a broken or hostile file', () => {
    const empty = { bounds: null, maximized: false, order: [], selected: null, allowedLinks: [] }
    expect(parseWindowState('{')).toEqual(empty)
    expect(parseWindowState('[]')).toEqual(empty)
    expect(parseWindowState(JSON.stringify({ bounds: { x: 'a', y: 0, width: 10, height: 10 }, order: 'a', selected: 4, allowedLinks: 'vscode' }))).toEqual(empty)
    const schemes = ['VSCode', 'file:', 'x y', 3, '', 'c'].map(scheme => ({ devtool: 'local|acme|6730', scheme }))
    expect(parseWindowState(JSON.stringify({ allowedLinks: [...schemes, { devtool: '', scheme: 'vscode' }, { scheme: 'vscode' }, 'vscode', null] })).allowedLinks).toEqual([])
  })
})

describe('WindowState', () => {
  let folders: TempFolders

  beforeEach(() => {
    folders = tempFolders()
  })

  afterEach(() => folders.dispose())

  it('writes the state and reads it back', async () => {
    const state = new WindowState(folders.state)
    await state.load()
    state.update({ order: ['local|a|1'], selected: 'local|a|1' })
    state.flush()
    expect(JSON.parse(readFileSync(path.join(folders.state, 'window.json'), 'utf8'))).toMatchObject({ order: ['local|a|1'], selected: 'local|a|1' })
    const again = new WindowState(folders.state)
    await again.load()
    expect(again.data.selected).toBe('local|a|1')
  })
})
