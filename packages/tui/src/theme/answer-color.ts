import { RGBA } from "@opentui/core"
import type { Theme } from "."
import { contrast, luminance } from "../util/contrast"
import { colorHue } from "./tool-code"

// Colors in an answer: a markdown link whose address is a color, `[failed](color:red)`. Anything that draws the text
// without knowing them still shows the word.

// Below this a color is too close to the background to read.
const readable = 3

// Each name's hue in degrees, the theme colors the nearest one is taken from, and the color where none of them is near,
// on a dark and on a light background.
const names = {
  red: { hue: 0, from: ["error", "diffRemoved", "accent"], dark: "#e06c75", light: "#c0303a" },
  green: { hue: 130, from: ["success", "diffAdded", "syntaxString"], dark: "#7fd88f", light: "#2f7d3a" },
  yellow: { hue: 45, from: ["warning", "syntaxType", "syntaxNumber"], dark: "#e5c07b", light: "#8a6100" },
  blue: { hue: 215, from: ["secondary", "primary", "info", "syntaxFunction"], dark: "#5c9cf5", light: "#1f5fbf" },
  purple: { hue: 275, from: ["accent", "syntaxKeyword", "secondary"], dark: "#9d7cd8", light: "#7a3fb5" },
} as const satisfies Record<string, { hue: number; from: readonly (keyof Theme)[]; dark: string; light: string }>

// What a link's address says about its color: undefined for an ordinary link, which an address that only looks like a
// color is too, null for a color that draws nothing, because colors are off or it could not be read on the theme's
// background.
export function answerColor(address: string, theme: Theme, enabled: boolean): RGBA | null | undefined {
  const color = /^color:(.*)$/is.exec(address)?.[1].trim().toLowerCase()
  if (color === undefined) return undefined
  const gray = color === "gray" || color === "grey"
  const name = Object.hasOwn(names, color) ? names[color as keyof typeof names] : undefined
  if (!gray && !name && !/^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/.test(color)) return undefined
  if (!enabled) return null
  if (gray) return theme.textMuted
  if (name) return named(name, theme)
  const hex = RGBA.fromHex(color)
  return isReadable(hex, theme) ? hex : null
}

function named(name: (typeof names)[keyof typeof names], theme: Theme) {
  const own = name.from
    .flatMap((slot) => {
      const hue = colorHue(theme[slot])
      if (hue === undefined || !isReadable(theme[slot], theme)) return []
      const apart = Math.abs(hue - name.hue)
      return [{ color: theme[slot], apart: Math.min(apart, 360 - apart) }]
    })
    .filter((item) => item.apart <= 35)
    .toSorted((a, b) => a.apart - b.apart)[0]?.color
  if (own) return own
  const [dark, light] = [RGBA.fromHex(name.dark), RGBA.fromHex(name.light)]
  // Behind a transparent background, light text means a dark terminal.
  if (theme.background.a === 0) return luminance(theme.text) > 0.18 ? dark : light
  return contrast(dark, theme.background) >= contrast(light, theme.background) ? dark : light
}

// A transparent background is the terminal's, which is not known.
function isReadable(color: RGBA, theme: Theme) {
  return theme.background.a === 0 || contrast(color, theme.background) >= readable
}
