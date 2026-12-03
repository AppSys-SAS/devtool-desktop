import { describe, expect, it } from 'vitest'
import type { ChromeColors } from '../../src/shared/api'
import { contrastRatio, deriveChromeColors, parseThemeColor } from '../../src/main/chrome-colors'

const HEX = /^#[0-9a-f]{6}$/

/**
 * Derives the colors of a theme color expected to be valid.
 * @param themeColor The theme color.
 * @returns The colors.
 */
function derive (themeColor: string): ChromeColors {
  const colors = deriveChromeColors(themeColor)
  expect(colors).not.toBeNull()
  return colors!
}

/**
 * Lists colors spread over the whole sRGB cube, grays included.
 * @returns The `#rrggbb` colors.
 */
function spreadColors (): string[] {
  const steps = [0, 34, 68, 102, 119, 136, 153, 170, 204, 238, 255]
  const hex = (value: number): string => value.toString(16).padStart(2, '0')
  const colors = steps.flatMap(red => steps.flatMap(green => steps.map(blue => `#${hex(red)}${hex(green)}${hex(blue)}`)))
  for (let gray = 0; gray < 256; gray++) {
    colors.push(`#${hex(gray)}${hex(gray)}${hex(gray)}`)
  }
  return colors
}

describe('parseThemeColor', () => {
  it('reads #rrggbb colors in any case and gives them in lower case', () => {
    expect(parseThemeColor('#1e293b')).toBe('#1e293b')
    expect(parseThemeColor('#ABCDEF')).toBe('#abcdef')
    expect(parseThemeColor('#aBc0F9')).toBe('#abc0f9')
  })

  it('refuses any other form or value', () => {
    for (const value of ['#fff', '#12345', '#1234567', '#12345g', '123456', 'red', 'rgb(0, 0, 0)', ' #123456', '#123456 ', '#123456\n', '#123456;background:url(x)', 'var(--x)', '', null, undefined, 0x123456, {}, ['#123456']]) {
      expect(parseThemeColor(value)).toBeNull()
    }
  })
})

describe('contrastRatio', () => {
  it('follows the WCAG ratio, whatever the order', () => {
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 5)
    expect(contrastRatio('#ffffff', '#000000')).toBeCloseTo(21, 5)
    expect(contrastRatio('#777777', '#777777')).toBe(1)
    expect(contrastRatio('#767676', '#ffffff')).toBeCloseTo(4.54, 2)
  })
})

describe('deriveChromeColors', () => {
  it('writes light text over a dark color, its surfaces lighter than the background', () => {
    const colors = derive('#1E293B')
    expect(colors.background).toBe('#1e293b')
    expect(colors.foreground).toBe('#ffffff')
    for (const surface of [colors.hover, colors.selected, colors.border]) {
      expect(contrastRatio(surface, '#000000')).toBeGreaterThan(contrastRatio(colors.background, '#000000'))
    }
    expect(contrastRatio(colors.selected, '#000000')).toBeGreaterThan(contrastRatio(colors.hover, '#000000'))
    expect(colors.mutedForeground).not.toBe(colors.foreground)
  })

  it('writes dark text over a light color, its surfaces darker than the background', () => {
    const colors = derive('#f5f0e6')
    expect(colors.foreground).toBe('#000000')
    for (const surface of [colors.hover, colors.selected, colors.border]) {
      expect(contrastRatio(surface, '#ffffff')).toBeGreaterThan(contrastRatio(colors.background, '#ffffff'))
    }
    expect(colors.mutedForeground).not.toBe(colors.foreground)
  })

  it('moves the surfaces of a mid color away from the text when nearing it would make the text unreadable', () => {
    const colors = derive('#777777')
    expect(colors.foreground).toBe('#000000')
    expect(contrastRatio(colors.selected, '#000000')).toBeGreaterThan(contrastRatio(colors.background, '#000000'))
    expect(colors.mutedForeground).toBe(colors.foreground)
  })

  it('keeps every text readable on the strip and on its surfaces, over the whole sRGB cube', () => {
    for (const themeColor of spreadColors()) {
      const colors = derive(themeColor)
      for (const value of Object.values(colors)) {
        expect(value).toMatch(HEX)
      }
      for (const surface of [colors.background, colors.hover, colors.selected, colors.border]) {
        expect(contrastRatio(colors.foreground, surface), `${themeColor} text on ${surface}`).toBeGreaterThanOrEqual(4.5)
        expect(contrastRatio(colors.mutedForeground, surface), `${themeColor} secondary text on ${surface}`).toBeGreaterThanOrEqual(4.5)
      }
      expect(new Set([colors.background, colors.hover, colors.selected, colors.border]).size, themeColor).toBe(4)
    }
  })

  it('gives nothing for a theme color in another form', () => {
    for (const value of ['red', '', '#abc', '#ABCDEF0', 'rgb(1, 2, 3)', '#zzzzzz']) {
      expect(deriveChromeColors(value)).toBeNull()
    }
  })
})
