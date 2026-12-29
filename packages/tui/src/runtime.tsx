import path from "path"

export function abbreviateHome(input: string, home: string) {
  if (!home) return input
  const relative = path.relative(home, input)
  if (relative === "") return "~"
  if (relative === ".." || relative.startsWith(".." + path.sep) || path.isAbsolute(relative)) return input
  return "~" + path.sep + relative
}

// A directory as the prompt, the sidebar and the home screen show it: below the deepest of `roots`
// (tui.json's path_display.roots) that holds it, or in full with the home directory as ~.
export function displayPath(input: string, home: string, roots: readonly string[] = []) {
  const below = roots
    .map((root) => path.relative(root === "~" || root.startsWith("~/") ? path.join(home, root.slice(1)) : root, input))
    .filter((relative) => relative && relative !== ".." && !relative.startsWith(".." + path.sep))
    .filter((relative) => !path.isAbsolute(relative))
    .toSorted((a, b) => a.length - b.length)
  return below[0] ?? abbreviateHome(input, home)
}
