import { $ } from "bun"
import { mkdir, rename, rm } from "node:fs/promises"
import path from "node:path"
import workspace from "../../../package.json"
import pkg from "../package.json"

type Target = { readonly os: string; readonly arch: "arm64" | "x64" }

export async function installTargetNative(dir: string, target: Target) {
  const platform = `${target.os}-${target.arch}`
  const linux = target.os === "linux"
  // OpenTUI and Parcel lack libc metadata; their package names distinguish the Linux ABIs.
  const dependencies = {
    [`@opentui/core-${platform}`]: workspace.workspaces.catalog["@opentui/core"],
    [`@parcel/watcher-${platform}${linux ? "-glibc" : ""}`]: pkg.dependencies["@parcel/watcher"],
    [`@ff-labs/fff-bin-${platform}${linux ? "-gnu" : ""}`]: pkg.dependencies["@ff-labs/fff-bun"],
  }
  const root = path.resolve(dir, "../..")
  const lockPath = path.join(root, "bun.lock")
  const lock: unknown = Bun.JSON5.parse(await Bun.file(lockPath).text())
  if (
    !lock ||
    typeof lock !== "object" ||
    !("lockfileVersion" in lock) ||
    lock.lockfileVersion !== 1 ||
    !("configVersion" in lock) ||
    lock.configVersion !== 1 ||
    !("packages" in lock) ||
    !lock.packages ||
    typeof lock.packages !== "object"
  ) {
    throw new Error(`Unsupported workspace lock format: ${lockPath}`)
  }

  const entries = new Map(Object.entries(lock.packages))
  const packages = Object.fromEntries(
    Object.entries(dependencies).map(([name, version]) => {
      const entry: unknown = entries.get(name)
      if (!isLockedLeaf(entry, `${name}@${version}`, target)) {
        throw new Error(`Expected a locked native leaf for ${name}@${version} in ${lockPath}`)
      }
      return [name, entry]
    }),
  )

  const stage = path.join(dir, "dist/.target-native")
  await mkdir(stage, { recursive: true })
  try {
    const name = "opencode-target-native"
    await Bun.write(path.join(stage, "package.json"), JSON.stringify({ name, private: true, dependencies }))
    await Bun.write(
      path.join(stage, "bun.lock"),
      JSON.stringify({
        lockfileVersion: lock.lockfileVersion,
        configVersion: lock.configVersion,
        workspaces: { "": { name, dependencies } },
        packages,
      }),
    )
    const platformFlags = [`--os=${target.os}`, `--cpu=${target.arch}`, ...(linux ? ["--libc=glibc"] : [])]
    // Use a fresh package cache so a previously extracted same-version directory cannot bypass tarball verification.
    await $`bun install --config=${path.join(root, "bunfig.toml")} --cache-dir=${path.join(stage, "cache")} --frozen-lockfile --no-save --ignore-scripts --linker=hoisted ${platformFlags}`.cwd(stage)
    for (const name of Object.keys(dependencies)) {
      const destination = path.join(root, "node_modules", name)
      await mkdir(path.dirname(destination), { recursive: true })
      await rename(path.join(stage, "node_modules", name), destination)
    }
  } finally {
    await rm(stage, { recursive: true, force: true })
  }
}

function isLockedLeaf(entry: unknown, spec: string, target: Target) {
  if (!Array.isArray(entry) || entry.length !== 4) return false
  const [locked, origin, metadata, integrity]: unknown[] = entry
  return (
    locked === spec &&
    typeof origin === "string" &&
    typeof integrity === "string" &&
    /^sha512-[A-Za-z0-9+/]{86}==$/.test(integrity) &&
    !!metadata &&
    typeof metadata === "object" &&
    "os" in metadata &&
    metadata.os === target.os &&
    "cpu" in metadata &&
    metadata.cpu === target.arch &&
    (!("libc" in metadata) || (target.os === "linux" && metadata.libc === "glibc")) &&
    Object.keys(metadata).every((key) => key === "os" || key === "cpu" || key === "libc")
  )
}
