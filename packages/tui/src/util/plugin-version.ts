import { execFile } from "node:child_process"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"

const exec = promisify(execFile)

// The configured plugin with a checkout on this machine that a name such as "OhMyOpenAgent" stands for: its directory's
// name, whatever the case and the punctuation. One from npm is left out: its spec says what was asked for, not what is
// installed.
export function findPlugin(specs: readonly string[], name: string) {
  return specs.find((spec) => {
    const directory = checkout(spec)
    return directory !== undefined && plain(path.basename(directory)) === plain(name)
  })
}

// The version of a plugin's checkout: its package.json's. A git checkout that is ahead of that release adds how far, as opencode's own fork builds do: 5.1.90-vt-348-51654f5 is 348 commits
// on top of release 5.1.90, which is commit 51654f5.
export async function pluginVersion(spec: string) {
  const directory = checkout(spec)
  if (!directory) return
  const version: unknown = await Bun.file(path.join(directory, "package.json"))
    .json()
    .then((manifest) => manifest.version)
    .catch(() => undefined)
  if (typeof version !== "string") return
  const git = (...args: string[]) =>
    exec("git", ["-C", directory, ...args]).then(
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

function checkout(spec: string) {
  const file = spec.startsWith("file://") ? fileURLToPath(spec) : path.isAbsolute(spec) ? spec : undefined
  return file && path.extname(file) ? path.dirname(file) : file
}
