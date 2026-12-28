import type { RGBA } from "@opentui/core"

// How far two colors are apart in brightness, from 1 (the same) to 21 (black on white), as WCAG measures it.
export function contrastRatio(a: RGBA, b: RGBA) {
  const [dark, light] = [luminance(a), luminance(b)].toSorted((x, y) => x - y)
  return (light + 0.05) / (dark + 0.05)
}

export function luminance(color: RGBA) {
  const linear = (channel: number) => (channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4)
  return 0.2126 * linear(color.r) + 0.7152 * linear(color.g) + 0.0722 * linear(color.b)
}
