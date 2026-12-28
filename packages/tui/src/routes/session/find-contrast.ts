import { RGBA } from "@opentui/core"
import { contrastRatio, luminance } from "../../util/contrast"

const black = RGBA.fromInts(0, 0, 0)
const white = RGBA.fromInts(255, 255, 255)

export function findContrast(foreground: RGBA, background: RGBA) {
  if (!background.a) return foreground
  if (foreground.a === 1 && contrastRatio(foreground, background) >= 4.5) return foreground
  const bg = luminance(background) + 0.05
  return bg / 0.05 >= 1.05 / bg ? black : white
}
