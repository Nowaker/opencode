import { $ } from "bun"
import { lstat, mkdir, rename, rm, rmdir } from "node:fs/promises"
import path from "node:path"

type Target = { readonly os: string; readonly arch: "arm64" | "x64" }

export async function installTargetNative(dir: string, target: Target) {
  const platform = `${target.os}-${target.arch}`
  const linux = target.os === "linux"
  // OpenTUI and Parcel lack libc metadata; their package names distinguish the Linux ABIs.
  const parents = {
    [`@opentui/core-${platform}`]: "@opentui/core",
    [`@parcel/watcher-${platform}${linux ? "-glibc" : ""}`]: "@parcel/watcher",
    [`@ff-labs/fff-bin-${platform}${linux ? "-gnu" : ""}`]: "@ff-labs/fff-bun",
  }
  const root = path.resolve(dir, "../..")
  const lockPath = path.join(root, "bun.lock")
  const lock: unknown = Bun.JSON5.parse(await Bun.file(lockPath).text())
  if (
    !lock ||
    typeof lock !== "object" ||
    !("lockfileVersion" in lock) ||
    (lock.lockfileVersion !== 1 && lock.lockfileVersion !== 3) ||
    !("configVersion" in lock) ||
    lock.configVersion !== 1 ||
    !("packages" in lock) ||
    !lock.packages ||
    typeof lock.packages !== "object"
  ) {
    throw new Error(`Unsupported workspace lock format: ${lockPath}`)
  }

  const entries = new Map<string, unknown>(Object.entries(lock.packages))
  const dependencies = Object.fromEntries(
    Object.entries(parents).map(([name, parent]) => {
      const parentEntry = lockedParentEntry(entries, parent)
      if (!parentEntry) throw new Error(`Expected exactly one locked version of ${parent} in ${lockPath}`)
      const version = lockedOptionalVersion(parentEntry, name)
      if (!version) throw new Error(`Expected ${name} in the locked optional dependencies of ${parent} in ${lockPath}`)
      return [name, version]
    }),
  )
  const packages = Object.fromEntries(
    Object.entries(dependencies).map(([name, version]) => {
      const entry = entries.get(name)
      if (!isLockedLeaf(entry, `${name}@${version}`, target)) {
        throw new Error(`Expected a locked native leaf for ${name}@${version} in ${lockPath}`)
      }
      return [name, entry]
    }),
  )

  // A later build clears dist; keep host originals stranded by a killed build outside it, under one fixed name
  // so the next build refuses instead of treating the stranded target leaves as host packages.
  const stage = path.join(dir, "dist-target-native")
  await mkdir(stage).catch((error: unknown) => {
    if (error instanceof Error && "code" in error && error.code === "EEXIST") {
      throw new Error(
        `An interrupted or concurrent target build left ${stage}; restore ${stage}/host/* into ${path.join(root, "node_modules")} and remove it`,
      )
    }
    throw error
  })
  const modules = path.join(root, "node_modules")
  const undo: (() => Promise<void>)[] = []
  async function ensureDirectory(directory: string) {
    const created = await mkdir(directory, { recursive: true })
    if (created) undo.push(() => rmdir(created))
  }
  const signals = ["SIGINT", "SIGTERM"] as const
  function interrupted(signal: NodeJS.Signals) {
    void restore()
      .catch((error: unknown) => console.error(error))
      .finally(() => process.kill(process.pid, signal))
  }
  for (const signal of signals) process.once(signal, interrupted)
  let restoring: Promise<void> | undefined
  function restore() {
    for (const signal of signals) process.off(signal, interrupted)
    restoring ??= (async () => {
      const errors: unknown[] = []
      for (const action of undo.toReversed()) {
        try {
          await action()
        } catch (error) {
          errors.push(error)
        }
      }
      if (errors.length) throw new AggregateError(errors, `Could not restore native packages; kept stage at ${stage}`)
      await rm(stage, { recursive: true, force: true })
    })()
    return restoring
  }
  try {
    const name = "opencode-target-native"
    await Bun.write(path.join(stage, "package.json"), JSON.stringify({ name, private: true, dependencies }))
    await Bun.write(
      path.join(stage, "bun.lock"),
      JSON.stringify({
        // The standalone native subset has no scoped overrides and still uses format 1.
        lockfileVersion: 1,
        configVersion: lock.configVersion,
        workspaces: { "": { name, dependencies } },
        packages,
      }),
    )
    const platformFlags = [`--os=${target.os}`, `--cpu=${target.arch}`, ...(linux ? ["--libc=glibc"] : [])]
    // Use a fresh package cache so a previously extracted same-version directory cannot bypass tarball verification.
    await $`bun install --config=${path.join(root, "bunfig.toml")} --frozen-lockfile --no-save --ignore-scripts --linker=hoisted ${platformFlags}`
      .cwd(stage)
      .env({ ...process.env, BUN_INSTALL_CACHE_DIR: path.join(stage, "cache") })
    await ensureDirectory(modules)
    for (const name of Object.keys(dependencies)) {
      const destination = path.join(modules, name)
      await ensureDirectory(path.dirname(destination))
      const existing = await lstat(destination).catch((error: unknown) => {
        if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined
        throw error
      })
      if (existing) {
        const original = path.join(stage, "host", name)
        await mkdir(path.dirname(original), { recursive: true })
        await move(destination, original)
        undo.push(() => rename(original, destination))
      }
      await move(path.join(stage, "node_modules", name), destination)
      undo.push(() => rm(destination, { recursive: true, force: true }))
    }
    return restore
  } catch (error) {
    await restore().catch((restorationError: unknown) => {
      throw new AggregateError([error, restorationError], `Could not install target native packages for ${platform}`)
    })
    throw error
  }
}

async function move(from: string, to: string) {
  await rename(from, to).catch((error: unknown) => {
    if (error instanceof Error && "code" in error && error.code === "EXDEV") {
      throw new Error(`The target-native stage and node_modules must share a filesystem: cannot move ${from} to ${to}`)
    }
    throw error
  })
}

// Refuse when any nested lock key pins the parent to another version, so the leaf version read here is the one compiled.
function lockedParentEntry(entries: Map<string, unknown>, parent: string) {
  const specs = new Set<unknown>()
  for (const [key, entry] of entries) {
    if (key === parent || key.endsWith(`/${parent}`)) specs.add(Array.isArray(entry) ? entry[0] : undefined)
  }
  const entry = entries.get(parent)
  if (specs.size !== 1 || !Array.isArray(entry) || typeof entry[0] !== "string" || !entry[0].startsWith(`${parent}@`)) return
  return entry
}

function lockedOptionalVersion(entry: unknown, name: string) {
  if (!Array.isArray(entry)) return
  const metadata: unknown = entry[2]
  if (!metadata || typeof metadata !== "object" || !("optionalDependencies" in metadata)) return
  const optional = metadata.optionalDependencies
  if (!optional || typeof optional !== "object") return
  const version: unknown = new Map(Object.entries(optional)).get(name)
  return typeof version === "string" ? version : undefined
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
