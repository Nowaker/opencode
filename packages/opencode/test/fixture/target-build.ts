import { $ } from "bun"
import { createHash } from "node:crypto"
import { copyFile, mkdir, mkdtemp, rm, stat, symlink } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

const version = "1.0.0"
const families = [
  ["@opentui/core", "@opentui/core", "", false],
  ["@parcel/watcher", "@parcel/watcher", "-glibc", false],
  ["@ff-labs/fff-bun", "@ff-labs/fff-bin", "-gnu", true],
  ["fixture-host-tool", "fixture-host-tool", "", true],
] as const
const dependencies = { "@opentui/core": "catalog:", "@parcel/watcher": version, "@ff-labs/fff-bun": version }
type RegistryPackage = { readonly fields: object; readonly version: string; readonly native?: true }
const registryPackages = new Map(
  families.flatMap<[string, RegistryPackage]>(([name, prefix, gnuSuffix, declaresLibc]) => {
    // OpenTUI and Parcel omit libc metadata from both Linux builds; FFF declares it.
    const artifacts = [
      [`${prefix}-darwin-arm64`, { os: ["darwin"], cpu: ["arm64"] }],
      [`${prefix}-darwin-x64`, { os: ["darwin"], cpu: ["x64"] }],
      [`${prefix}-linux-x64${gnuSuffix}`, { os: ["linux"], cpu: ["x64"], ...(declaresLibc ? { libc: ["glibc"] } : {}) }],
      [`${prefix}-linux-x64-musl`, { os: ["linux"], cpu: ["x64"], ...(declaresLibc ? { libc: ["musl"] } : {}) }],
      [`${prefix}-freebsd-x64`, { os: ["freebsd"], cpu: ["x64"] }],
    ] as const
    const leaves = artifacts.map<[string, RegistryPackage]>(([artifact, fields]) => [
      artifact,
      { fields, native: true, version: artifact === "@opentui/core-darwin-arm64" ? "1.0.1" : version },
    ])
    const optionalDependencies = Object.fromEntries(leaves.map(([artifact, leaf]) => [artifact, leaf.version]))
    return [[name, { fields: { optionalDependencies }, version }], ...leaves]
  }),
)
const nativeNames = [...registryPackages].filter(([, pkg]) => pkg.native).map(([name]) => name).sort()
const nativeProbe = `
  import { realpathSync } from "node:fs"
  import { createRequire } from "node:module"
  async function nativePayloads(scope) {
    const require = createRequire(realpathSync(scope) + "/package.json")
    const payloads = []
    for (const name of ${JSON.stringify(nativeNames)}) {
      try {
        payloads.push((await Bun.file(require.resolve(name + "/payload.txt")).text()).trim())
      } catch (error) {
        if (error.code !== "MODULE_NOT_FOUND") throw error
      }
    }
    return payloads
  }
  const entries = {}
  for (const scope of process.argv.slice(2)) {
    if (await Bun.file(scope + "/package.json").exists()) entries[scope] = await nativePayloads(scope)
  }
  console.log(JSON.stringify(entries))
`
const credentials = { SENTRY_AUTH_TOKEN: "fixture-token", SENTRY_ORG: "fixture-org", SENTRY_PROJECT: "fixture-project" }

type BuildInvocation = {
  readonly args: readonly string[]
  readonly outcome?: "success" | "error" | "TERM" | "KILL" | "integrity-error"
  readonly credentials?: "inherited" | "dotenv"
}

export async function targetBuildFixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), "opencode-test-target-build-"))
  const cli = path.join(root, "packages/opencode")
  const core = path.join(root, "packages/core")
  const app = path.join(root, "packages/app")
  const lockPath = path.join(root, "bun.lock")
  const manifestPath = path.join(cli, "package.json")
  const rootManifestPath = path.join(root, "package.json")
  const probePath = path.join(root, "probe-native-payloads.ts")
  const integrities = new Map<string, string>()
  const downloads = new Set<string>()
  async function pack(name: string) {
    const dir = path.join(root, "registry", encodeURIComponent(name))
    const tarball = `${dir}.tgz`
    await $`tar -czf ${tarball} -C ${dir} package`.quiet()
    const digest = createHash("sha512").update(await Bun.file(tarball).bytes()).digest("base64")
    integrities.set(name, `sha512-${digest}`)
  }
  const originalManifests = [
    JSON.stringify({ name: "opencode", dependencies }, null, 4) + "\n",
    JSON.stringify({
      name: "target-build-fixture",
      private: true,
      devDependencies: { "fixture-host-tool": version },
      workspaces: { packages: ["packages/opencode", "packages/core"], catalog: { "@opentui/core": version } },
    }),
  ] as const
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      const url = new URL(req.url)
      const name = decodeURIComponent(url.pathname.slice(1))
      const pkg = registryPackages.get(name)
      if (pkg) {
        const tarball = new URL(`/tarball/${encodeURIComponent(name)}.tgz`, url).href
        return Response.json({
          name,
          "dist-tags": { latest: pkg.version },
          versions: {
            [pkg.version]: { name, version: pkg.version, ...pkg.fields, dist: { tarball, integrity: integrities.get(name) } },
          },
        })
      }
      if (name.startsWith("tarball/")) {
        if (registryPackages.get(name.slice(8, -4))?.native) downloads.add(name.slice(8, -4))
        return new Response(Bun.file(path.join(root, "registry", encodeURIComponent(name.slice(8)))))
      }
      return new Response(null, { status: 404 })
    },
  })

  try {
    const registry = path.join(root, "registry")
    for (const [name, pkg] of registryPackages) {
      const dir = path.join(registry, encodeURIComponent(name))
      await write(path.join(dir, "package/package.json"), JSON.stringify({ name, version: pkg.version, ...pkg.fields }))
      if (pkg.native) await Bun.write(path.join(dir, "package/payload.txt"), `${name}\n`)
      await pack(name)
    }

    await write(rootManifestPath, originalManifests[1])
    await write(path.join(root, "bunfig.toml"), "[install]\nexact = true\n")
    await write(manifestPath, originalManifests[0])
    await write(path.join(core, "package.json"), JSON.stringify({ name: "fixture-core", dependencies }))
    await write(path.join(cli, "script/generate.ts"), 'export const modelsData = "{}"\n')
    await write(
      path.join(cli, "script/node_modules/@opencode-ai/script/index.js"),
      `
      export const Script = { channel: "latest", version: "1.0.0", release: false }
    `,
    )
    await write(
      path.join(cli, "script/node_modules/@opentui/solid/bun-plugin.js"),
      `
      export const createSolidTransformPlugin = () => ({ name: "fixture" })
    `,
    )
    await write(
      path.join(cli, "script/node_modules/@opentui/core/package.json"),
      JSON.stringify({ exports: { "./parser.worker": "./worker.js" } }),
    )
    await Bun.write(path.join(cli, "script/node_modules/@opentui/core/worker.js"), "")
    await copyFile(path.resolve(import.meta.dir, "../../script/build.ts"), path.join(cli, "script/build.ts"))
    await copyFile(path.resolve(import.meta.dir, "../../script/target-native.ts"), path.join(cli, "script/target-native.ts"))
    await write(path.join(app, "package.json"), JSON.stringify({ name: "fixture-app", scripts: { build: "bun render.ts" } }))
    await copyFile(path.resolve(import.meta.dir, "../../../app/vite.config.ts"), path.join(app, "vite.config.ts"))
    await write(path.join(app, "node_modules/vite/index.js"), "export const defineConfig = (config) => config\n")
    await write(
      path.join(app, "node_modules/@sentry/vite-plugin/index.js"),
      `
      import { writeFileSync } from "node:fs"
      export function sentryVitePlugin() {
        writeFileSync("sentry-release", "registered")
        return { name: "sentry" }
      }
    `,
    )
    await write(path.join(app, "vite.js"), "export default { name: 'fixture-app' }\n")
    await write(
      path.join(app, "render.ts"),
      `
      import "./vite.config.ts"
      await Bun.write("dist/index.html", "<main>Fixture Web UI</main>\\n")
    `,
    )
    await Bun.write(probePath, nativeProbe)
    await write(
      path.join(root, "capture-compile.ts"),
      `
      import { $ } from "bun"
      import { chmod } from "node:fs/promises"
      const probe = ${JSON.stringify(probePath)}
      Bun.build = async (options) => {
        const map = options.files?.["opencode-web-ui.gen.ts"]
        if (typeof map === "string" && map.includes('"index.html":')) {
          await Bun.write("embedded-index.html", Bun.file("../app/dist/index.html"))
        }
        if (process.argv.some((arg) => arg.startsWith("--target="))) {
          const scopes = [".", "../core", "node_modules/@opentui/core", "../core/node_modules/@ff-labs/fff-bun"]
          const payloads = await $\`\${process.execPath} --no-install \${probe} \${scopes}\`.text()
          await Bun.write("compiled-native-payloads.json", payloads)
        }
        if (process.env.FIXTURE_OUTCOME === "error") throw new Error("fixture compile failure")
        if (process.env.FIXTURE_OUTCOME === "TERM") process.kill(process.pid, "SIGTERM")
        if (process.env.FIXTURE_OUTCOME === "KILL") process.kill(process.pid, "SIGKILL")
        await Bun.write(options.compile.outfile, "#!/bin/sh\\nprintf 'fixture-version\\n'\\n")
        await chmod(options.compile.outfile, 0o755)
        return { success: true, outputs: [], logs: [] }
      }
    `,
    )
    await mkdir(path.join(root, "bin"))
    await symlink(process.execPath, path.join(root, "bin/bun"))
    const env = {
      HOME: root,
      PATH: `${path.join(root, "bin")}:${process.env.PATH ?? ""}`,
      BUN_CONFIG_REGISTRY: server.url.origin,
      BUN_INSTALL_CACHE_DIR: path.join(root, "cache"),
    }
    return {
      originalManifests,
      manifests: () => Promise.all([Bun.file(manifestPath).text(), Bun.file(rootManifestPath).text()]),
      lockExists: () => Bun.file(lockPath).exists(),
      async seedLock() {
        await $`${process.execPath} install --lockfile-only`.cwd(root).env(env).quiet()
        const text = await Bun.file(lockPath).text()
        // Bun 1.4.5 generates v2; the fork's checked-in v1 lock uses the same registry leaf tuples.
        await Bun.write(lockPath, text.replace('"lockfileVersion": 2,', '"lockfileVersion": 1,'))
      },
      async replaceNativeTarball(name: string) {
        await Bun.write(path.join(registry, encodeURIComponent(name), "package/payload.txt"), "replacement bytes\n")
        await pack(name)
        await rm(env.BUN_INSTALL_CACHE_DIR, { recursive: true, force: true })
        downloads.clear()
      },
      async installHost(linker: "isolated" | "hoisted" = "isolated") {
        await $`${process.execPath} install --frozen-lockfile --linker=${linker}`.cwd(root).env(env).quiet()
        downloads.clear()
      },
      async lockState() {
        const info = await stat(lockPath)
        return { text: await Bun.file(lockPath).text(), inode: info.ino, modified: info.mtimeMs }
      },
      nativeDownloads: () => [...downloads].sort(),
      async nativePayloads(scope: string) {
        const output: Record<string, string[]> = await $`${process.execPath} --no-install ${probePath} ${scope}`
          .cwd(root)
          .env(env)
          .json()
        return output[scope]
      },
      rootModules: path.join(root, "node_modules"),
      targetStage: path.join(cli, "dist-target-native"),
      compiledNativePayloads: (): Promise<Record<string, string[]>> =>
        Bun.file(path.join(cli, "compiled-native-payloads.json")).json(),
      consumers: {
        cli,
        core,
        hostTool: path.join(root, "node_modules/fixture-host-tool"),
      },
      embeddedPage: () => Bun.file(path.join(cli, "embedded-index.html")).text(),
      sentryRelease: () => Bun.file(path.join(app, "sentry-release")).exists(),
      async run(input: BuildInvocation) {
        if (input.credentials === "dotenv") {
          await Bun.write(
            path.join(app, ".env"),
            Object.entries(credentials)
              .map(([key, value]) => `${key}=${value}\n`)
              .join(""),
          )
        }
        const child = Bun.spawn(
          [
            process.execPath,
            "--no-install",
            "--preload",
            path.join(root, "capture-compile.ts"),
            "./script/build.ts",
            ...input.args,
          ],
          {
            cwd: cli,
            env: {
              ...env,
              FIXTURE_OUTCOME: input.outcome,
              ...(input.credentials === "inherited" ? credentials : {}),
            },
            stdout: "pipe",
            stderr: "pipe",
            signal: AbortSignal.timeout(15_000),
          },
        )
        const [exit, stdout, stderr] = await Promise.all([
          child.exited,
          new Response(child.stdout).text(),
          new Response(child.stderr).text(),
        ])
        const expected = { success: 0, error: 1, TERM: "SIGTERM", KILL: "SIGKILL", "integrity-error": 1 }[input.outcome ?? "success"]
        const actual = child.signalCode ?? exit
        if (actual !== expected)
          throw new Error(`Build fixture exited ${actual} (expected ${expected}):\n${stdout}${stderr}`)
        return `${stdout}${stderr}`
      },
      async [Symbol.asyncDispose]() {
        await server.stop(true)
        await rm(root, { recursive: true, force: true })
      },
    }
  } catch (error) {
    await server.stop(true)
    await rm(root, { recursive: true, force: true })
    throw error
  }
}

async function write(file: string, text: string) {
  await mkdir(path.dirname(file), { recursive: true })
  await Bun.write(file, text)
}
