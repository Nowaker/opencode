export function fitStartupProgress(text: string, columns: number) {
  if (columns <= 0) return ""
  if (Bun.stringWidth(text) <= columns) return text
  let prefix = ""
  let width = 0
  for (const char of text) {
    width += Bun.stringWidth(char)
    if (width >= columns) break
    prefix += char
  }
  return prefix + "…"
}
