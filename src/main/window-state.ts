import { mkdirSync, renameSync, writeFileSync } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'

/** Most tab keys remembered for their order. */
const MAX_ORDER = 100

/** Wait after a change before writing it. */
const WRITE_DELAY_MS = 500

/** Most links of other applications remembered. */
const MAX_ALLOWED_LINKS = 200

/** A scheme of links of an application, lower case, without the colon, a drive letter never passing for one. */
const SCHEME = /^[a-z][a-z0-9+.-]+$/

/** Position and size of the window. */
export interface Bounds {
  x: number
  y: number
  width: number
  height: number
}

/** A scheme of links of another application the person chose to always open from the page of a devtool. */
export interface AllowedLink {
  /** The key of the devtool. */
  devtool: string
  /** The scheme, without the colon. */
  scheme: string
}

/** What the window remembers between runs. */
export interface WindowStateData {
  bounds: Bounds | null
  maximized: boolean
  /** Keys of the tabs, in the order they were first seen. */
  order: string[]
  /** Key of the last selected tab. */
  selected: string | null
  /** The links of other applications the person chose to always open, by devtool. */
  allowedLinks: AllowedLink[]
}

/**
 * Keeps the valid links of other applications read from the file, once each.
 * @param value The value read.
 * @returns The links.
 */
function asAllowedLinks (value: unknown): AllowedLink[] {
  if (!Array.isArray(value)) {
    return []
  }
  const links = new Map<string, AllowedLink>()
  for (const item of value as unknown[]) {
    const { devtool, scheme } = (typeof item === 'object' && item !== null ? item : {}) as Record<string, unknown>
    if (typeof devtool === 'string' && devtool && typeof scheme === 'string' && SCHEME.test(scheme)) {
      links.set(JSON.stringify([devtool, scheme]), { devtool, scheme })
    }
  }
  return [...links.values()].slice(-MAX_ALLOWED_LINKS)
}

/**
 * Checks bounds read from the file.
 * @param value The value read.
 * @returns The bounds, null when not valid.
 */
function asBounds (value: unknown): Bounds | null {
  if (typeof value !== 'object' || value === null) {
    return null
  }
  const { x, y, width, height } = value as Record<string, unknown>
  const valid = [x, y, width, height].every(Number.isFinite) && (width as number) >= 200 && (height as number) >= 150
  return valid ? { x: x as number, y: y as number, width: width as number, height: height as number } : null
}

/**
 * Parses the window state file, keeping what is valid of it.
 * @param text The content of the file.
 * @returns The state.
 */
export function parseWindowState (text: string): WindowStateData {
  let value: Record<string, unknown> = {}
  try {
    const parsed: unknown = JSON.parse(text)
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      value = parsed as Record<string, unknown>
    }
  } catch {
    value = {}
  }
  const order = Array.isArray(value.order) ? value.order.filter((key): key is string => typeof key === 'string') : []
  return {
    bounds: asBounds(value.bounds),
    maximized: value.maximized === true,
    order: [...new Set(order)].slice(-MAX_ORDER),
    selected: typeof value.selected === 'string' ? value.selected : null,
    allowedLinks: asAllowedLinks(value.allowedLinks)
  }
}

/** The state of the window kept in `window.json`, written shortly after each change. */
export class WindowState {
  private readonly _file: string

  private _data: WindowStateData = { bounds: null, maximized: false, order: [], selected: null, allowedLinks: [] }

  private _timer: NodeJS.Timeout | null = null

  /**
   * Keeps the state in a file.
   * @param folder The folder of the file.
   */
  constructor (folder: string) {
    this._file = path.join(folder, 'window.json')
  }

  /**
   * Gives the state.
   * @returns The state, as last read or changed.
   */
  get data (): Readonly<WindowStateData> {
    return this._data
  }

  /**
   * Reads the file, an unreadable file giving the default state.
   * @returns Resolves once read.
   */
  async load (): Promise<void> {
    const text = await fs.readFile(this._file, 'utf8').catch(() => '')
    this._data = parseWindowState(text)
  }

  /**
   * Changes the state and writes it soon.
   * @param change The keys changed.
   */
  update (change: Partial<WindowStateData>): void {
    this._data = { ...this._data, ...change }
    if (this._data.order.length > MAX_ORDER) {
      this._data.order = this._data.order.slice(-MAX_ORDER)
    }
    if (this._timer) {
      clearTimeout(this._timer)
    }
    this._timer = setTimeout(() => this.flush(), WRITE_DELAY_MS)
  }

  /**
   * Writes the state now, never throwing.
   * @returns True when written.
   */
  flush (): boolean {
    if (this._timer) {
      clearTimeout(this._timer)
      this._timer = null
    }
    try {
      mkdirSync(path.dirname(this._file), { recursive: true, mode: 0o700 })
      const temporary = `${this._file}.tmp`
      writeFileSync(temporary, `${JSON.stringify(this._data)}\n`, { mode: 0o600 })
      renameSync(temporary, this._file)
      return true
    } catch {
      return false
    }
  }
}
