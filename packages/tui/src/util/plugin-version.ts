import { execFile } from "node:child_process"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"

const exec = promisify(execFile)

// The configured plugin a name such as "OhMyOpenAgent" stands for: its package name or, for one loaded from disk,
// its directory's, whatever the case and the punctuation.
export function findPlugin(specs: readonly string[], name: string) {
  return specs.find((spec) => plain(local(spec)?.name ?? npm(spec).name) === plain(name))
}

// A plugin's version: the one its spec asks npm for, or its package.json's when it is loaded from disk. A git checkout
// that is ahead of that release adds how far, as opencode's own fork builds do: 5.1.90-vt-348-51654f5 is 348 commits
// on top of release 5.1.90, which is commit 51654f5.
export async function pluginVersion(spec: string) {
  const plugin = local(spec)
  if (!plugin) return npm(spec).version
  const version: unknown = await Bun.file(path.join(plugin.directory, "package.json"))
    .json()
    .then((manifest) => manifest.version)
    .catch(() => undefined)
  if (typeof version !== "string") return
  const git = (...args: string[]) =>
    exec("git", ["-C", plugin.directory, ...args]).then(
      (result) => result.stdout.trim(),
      () => "",
    )
  // Inside someone else's repository the commits say nothing about the plugin.
  if ((await git("rev-parse", "--show-prefix", "--is-inside-work-tree")) !== "true") return version
  const release =
    (await git("rev-parse", "--verify", "--quiet", `v${version}^{commit}`)) ||
    (await git("log", "-1", "--format=%H", `--grep=^release: v${version.replaceAll(".", "\\.")}$`))
  const ahead = release && (await git("rev-list", "--count", `${release}..HEAD`))
  return ahead && ahead !== "0" ? `${version}-vt-${ahead}-${release.slice(0, 7)}` : version
}

const plain = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, "")

function local(spec: string) {
  const file = spec.startsWith("file://") ? fileURLToPath(spec) : path.isAbsolute(spec) ? spec : undefined
  if (!file) return
  const directory = path.extname(file) ? path.dirname(file) : file
  return { directory, name: path.basename(directory) }
}

function npm(spec: string) {
  const at = spec.lastIndexOf("@")
  if (at <= 0) return { name: spec, version: "latest" }
  return { name: spec.slice(0, at), version: spec.slice(at + 1) }
}
