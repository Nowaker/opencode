/** The end of `text` within both limits; `cut` when that is not all of it, `lineCut` when it begins inside a line. */
export function tail(text: string, maxLines: number, maxBytes: number) {
  const lines = text.split("\n")
  if (lines.length <= maxLines && Buffer.byteLength(text, "utf-8") <= maxBytes) {
    return {
      text,
      cut: false,
      lineCut: false,
    }
  }

  const out: string[] = []
  let bytes = 0
  let lineCut = false
  for (let i = lines.length - 1; i >= 0 && out.length < maxLines; i--) {
    const size = Buffer.byteLength(lines[i], "utf-8") + (out.length > 0 ? 1 : 0)
    if (bytes + size > maxBytes) {
      // A line that doesn't fit is left out, unless that would leave more than half of the room empty.
      if (bytes < maxBytes / 2) {
        lineCut = true
        const buf = Buffer.from(lines[i], "utf-8")
        let start = bytes + size - maxBytes
        while (start < buf.length && (buf[start] & 0xc0) === 0x80) start++
        out.unshift(buf.subarray(start).toString("utf-8"))
      }
      break
    }
    out.unshift(lines[i])
    bytes += size
  }
  return {
    text: out.join("\n"),
    cut: true,
    lineCut,
  }
}
