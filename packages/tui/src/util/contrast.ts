import type { RGBA } from "@opentui/core"

export function luminance(color: RGBA) {
  const linear = (channel: number) => channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
  return 0.2126 * linear(color.r) + 0.7152 * linear(color.g) + 0.0722 * linear(color.b)
}

/** The WCAG contrast ratio of two opaque colors, from 1 to 21. */
export function contrast(a: RGBA, b: RGBA) {
  const [first, second] = [luminance(a) + 0.05, luminance(b) + 0.05]
  return Math.max(first, second) / Math.min(first, second)
}
