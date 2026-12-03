import { describe, expect, it } from 'vitest'
import { decodeWslOutput, defaultWslExecutable, parseDistroList } from '../../src/main/wsl'

const LIST = 'Ubuntu\r\nDebian-12\r\n'

describe('decodeWslOutput', () => {
  it('reads UTF-16LE with a BOM', () => {
    expect(decodeWslOutput(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(LIST, 'utf16le')]))).toBe(LIST)
  })

  it('reads UTF-16LE without a BOM', () => {
    expect(decodeWslOutput(Buffer.from(LIST, 'utf16le'))).toBe(LIST)
  })

  it('reads UTF-8, with or without a BOM, as printed under WSL_UTF8', () => {
    expect(decodeWslOutput(Buffer.from(LIST, 'utf8'))).toBe(LIST)
    expect(decodeWslOutput(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(LIST, 'utf8')]))).toBe(LIST)
  })

  it('drops stray NUL characters', () => {
    expect(decodeWslOutput(Buffer.from('Ubuntu\0\r\n\0', 'utf8'))).toBe('Ubuntu\r\n')
  })
})

describe('parseDistroList', () => {
  it('keeps the distribution names of every encoding', () => {
    for (const output of [Buffer.from(LIST, 'utf16le'), Buffer.from(LIST, 'utf8'), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(LIST, 'utf16le')])]) {
      expect(parseDistroList(output)).toEqual(['Ubuntu', 'Debian-12'])
    }
  })

  it('drops messages, which are not names', () => {
    expect(parseDistroList(Buffer.from('There are no running distributions.\r\n', 'utf16le'))).toEqual([])
    expect(parseDistroList(Buffer.from('', 'utf8'))).toEqual([])
  })
})

describe('defaultWslExecutable', () => {
  it('falls back to the PATH when the Windows folder is unknown', () => {
    expect(defaultWslExecutable({})).toBe('wsl.exe')
  })
})
