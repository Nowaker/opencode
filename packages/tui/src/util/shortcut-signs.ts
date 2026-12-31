// How a shortcut is drawn on screen: `ctrl+x alt+shift+k` as `^x ⌥⇧K`, on Linux as on a Mac, the way Vibeterm draws its
// own. Settings, their descriptions and texts for agents keep the words, and so does a key without a modifier, such as
// `tab` or `esc`. Each sign is one cell wide.
const MODIFIERS: Record<string, string> = {
  ctrl: "^", control: "^",
  alt: "⌥", option: "⌥", meta: "⌥",
  shift: "⇧",
}
const ORDER = "^⌥⇧"
const KEYS: Record<string, string> = {
  down: "↓", enter: "⏎", escape: "esc", left: "←", return: "⏎", right: "→", tab: "⇥", up: "↑",
}

export function drawShortcut(text: string): string
export function drawShortcut(text: string | undefined): string | undefined
export function drawShortcut(text: string | undefined) {
  return text?.replace(/(^|\s)((?:[a-z]+\+)+)([^\s]+?)(?=,?(?:\s|$))/gi, (_, before: string, modifiers: string, key: string) => {
    const names = modifiers.slice(0, -1).toLowerCase().split("+")
    const signs = names.flatMap((name) => MODIFIERS[name] ?? [])
    if (!signs.length) return before + modifiers + key
    // One without a sign, such as `super`, stays a word in front.
    const words = names.filter((name) => !MODIFIERS[name]).map((name) => `${name}+`)
    return before + words.join("") + [...ORDER].filter((sign) => signs.includes(sign)).join("") + drawKey(key, signs.includes("⇧"))
  })
}

function drawKey(key: string, shifted: boolean) {
  if (/^f\d{1,2}$/i.test(key)) return key.toUpperCase()
  return KEYS[key.toLowerCase()] ?? (shifted && key.length === 1 ? key.toUpperCase() : key)
}
