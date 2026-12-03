import type { ChromeColors } from '../shared/api'

/** Lowest contrast ratio of text over the chrome: that of normal text in WCAG AA. */
const MIN_CONTRAST = 4.5

/** Text over a dark chrome. */
const LIGHT_TEXT = '#ffffff'

/** Text over a light chrome. */
const DARK_TEXT = '#000000'

/** Share of a text color mixed into the background for each surface of the chrome. */
const SURFACE_SHARES = { hover: 0.08, selected: 0.14, border: 0.18, ring: 0.5 } as const

/** Shares of the background mixed into secondary text, from the faintest; the first one readable is used. */
const MUTED_SHARES = [0.4, 0.3, 0.2, 0.1, 0] as const

/** Red, green and blue channels of a color, from 0 to 255. */
type Rgb = [red: number, green: number, blue: number]

/**
 * Reads a theme color in the `#rrggbb` form, whatever the case of its digits.
 * @param value The color.
 * @returns The color in lower case, null when the value is not in that form.
 */
export function parseThemeColor (value: unknown): string | null {
  return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) ? value.toLowerCase() : null
}

/**
 * Splits a `#rrggbb` color into its channels.
 * @param color The color.
 * @returns Its channels.
 */
function channelsOf (color: string): Rgb {
  const value = Number.parseInt(color.slice(1), 16)
  return [value >> 16, (value >> 8) & 0xff, value & 0xff]
}

/**
 * Writes channels as a `#rrggbb` color.
 * @param channels The channels, rounded to the nearest integer.
 * @returns The color.
 */
function colorOf (channels: Rgb): string {
  return `#${channels.map(channel => Math.round(channel).toString(16).padStart(2, '0')).join('')}`
}

/**
 * Mixes a share of a color into another, channel by channel in sRGB.
 * @param base The color mixed into, `#rrggbb`.
 * @param added The color added, `#rrggbb`.
 * @param share The share of the added color, from 0 to 1.
 * @returns The `#rrggbb` mix.
 */
function mix (base: string, added: string, share: number): string {
  const [red, green, blue] = channelsOf(base)
  const [addedRed, addedGreen, addedBlue] = channelsOf(added)
  return colorOf([red + (addedRed - red) * share, green + (addedGreen - green) * share, blue + (addedBlue - blue) * share])
}

/**
 * Turns a gamma-encoded sRGB channel into its linear light, as WCAG defines it.
 * @param channel The channel, from 0 to 255.
 * @returns Its linear value, from 0 to 1.
 */
function linear (channel: number): number {
  const value = channel / 255
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
}

/**
 * Gives the relative luminance of a color, as WCAG defines it.
 * @param color The `#rrggbb` color.
 * @returns The luminance, from 0 for black to 1 for white.
 */
function luminanceOf (color: string): number {
  const [red, green, blue] = channelsOf(color)
  return 0.2126 * linear(red) + 0.7152 * linear(green) + 0.0722 * linear(blue)
}

/**
 * Gives the contrast ratio of two colors, as WCAG defines it.
 * @param first A `#rrggbb` color.
 * @param second Another `#rrggbb` color.
 * @returns The ratio, from 1 for the same luminance to 21 for black and white.
 */
export function contrastRatio (first: string, second: string): number {
  const one = luminanceOf(first)
  const other = luminanceOf(second)
  return (Math.max(one, other) + 0.05) / (Math.min(one, other) + 0.05)
}

/**
 * Derives the colors of the chrome from a theme color: text of the most contrasting of black and white, surfaces
 * mixing a small share of the text color into the background, or of the other one of black and white when the text
 * would not be readable on them, and secondary text as faint as it stays readable on the background and its surfaces.
 * @param themeColor The theme color, in the `#rrggbb` form.
 * @returns The colors, null when the theme color is not in that form.
 */
export function deriveChromeColors (themeColor: string): ChromeColors | null {
  const background = parseThemeColor(themeColor)
  if (!background) {
    return null
  }
  const foreground = contrastRatio(background, LIGHT_TEXT) >= contrastRatio(background, DARK_TEXT) ? LIGHT_TEXT : DARK_TEXT
  const readableTowardText = contrastRatio(foreground, mix(background, foreground, SURFACE_SHARES.border)) >= MIN_CONTRAST
  const surface = readableTowardText ? foreground : foreground === LIGHT_TEXT ? DARK_TEXT : LIGHT_TEXT
  const hover = mix(background, surface, SURFACE_SHARES.hover)
  const selected = mix(background, surface, SURFACE_SHARES.selected)
  const border = mix(background, surface, SURFACE_SHARES.border)
  const mutedShare = MUTED_SHARES.find(share => {
    const muted = mix(foreground, background, share)
    return [background, hover, selected, border].every(behind => contrastRatio(muted, behind) >= MIN_CONTRAST)
  }) ?? 0
  return {
    background,
    foreground,
    mutedForeground: mix(foreground, background, mutedShare),
    hover,
    selected,
    border,
    ring: mix(background, foreground, SURFACE_SHARES.ring)
  }
}
