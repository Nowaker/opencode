import { RGBA } from "@opentui/core"

const black = RGBA.fromInts(0, 0, 0)
const white = RGBA.fromInts(255, 255, 255)

function luminance(color: RGBA) {
  const linear = (channel: number) => channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
  return 0.2126 * linear(color.r) + 0.7152 * linear(color.g) + 0.0722 * linear(color.b)
}

export function findContrast(foreground: RGBA, background: RGBA) {
  if (!background.a) return foreground
  const bg = luminance(background) + 0.05
  const fg = luminance(foreground) + 0.05
  if (foreground.a === 1 && Math.max(fg, bg) / Math.min(fg, bg) >= 4.5) return foreground
  return bg / 0.05 >= 1.05 / bg ? black : white
}
