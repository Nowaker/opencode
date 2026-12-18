import { $ } from "bun"
import { createHash } from "node:crypto"
import { copyFile, mkdir, mkdtemp, rm, stat, symlink } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

const version = "1.0.0"
const nativePackages = [
  ["@opentui/core", "core"],
  ["@parcel/watcher", "watcher"],
  ["@ff-labs/fff-bun", "finder"],
] as const
const dependencies = { "@opentui/core": "catalog:", "@parcel/watcher": version, "@ff-labs/fff-bun": version }
type RegistryPackage = { readonly fields: object; readonly payload?: string }
const registryPackages = new Map(
  nativePackages.flatMap<[string, RegistryPackage]>(([name, payload]) => {
    const binary = `fixture-${payload}-freebsd`
    return [
      [name, { fields: { optionalDependencies: { [binary]: version } } }],
      [binary, { fields: { os: ["freebsd"] }, payload }],
    ]
  }),
)
const credentials = { SENTRY_AUTH_TOKEN: "fixture-token", SENTRY_ORG: "fixture-org", SENTRY_PROJECT: "fixture-project" }

type BuildInvocation = {
  readonly args: readonly string[]
  readonly outcome?: "success" | "error" | "TERM"
  readonly credentials?: "inherited" | "dotenv"
}

export async function targetBuildFixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), "opencode-test-target-build-"))
  const cli = path.join(root, "packages/opencode")
  const app = path.join(root, "packages/app")
  const lockPath = path.join(root, "bun.lock")
  const manifestPath = path.join(cli, "package.json")
  const rootManifestPath = path.join(root, "package.json")
  const integrities = new Map<string, string>()
  const originalManifests = [
    JSON.stringify({ name: "opencode", dependencies }, null, 4) + "\n",
    JSON.stringify({
      name: "target-build-fixture",
      private: true,
      workspaces: { packages: ["packages/opencode"], catalog: { "@opentui/core": version } },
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
          "dist-tags": { latest: version },
          versions: {
            [version]: { name, version, ...pkg.fields, dist: { tarball, integrity: integrities.get(name) } },
          },
        })
      }
      if (name.startsWith("tarball/")) {
        return new Response(Bun.file(path.join(root, "registry", encodeURIComponent(name.slice(8)))))
      }
      return new Response(null, { status: 404 })
    },
  })

  try {
    const registry = path.join(root, "registry")
    for (const [name, pkg] of registryPackages) {
      const dir = path.join(registry, encodeURIComponent(name))
      const tarball = `${dir}.tgz`
      await write(path.join(dir, "package/package.json"), JSON.stringify({ name, version, ...pkg.fields }))
      if (pkg.payload) await Bun.write(path.join(dir, "package/payload.txt"), `fixture ${pkg.payload}\n`)
      await $`tar -czf ${tarball} -C ${dir} package`.quiet()
      const digest = createHash("sha512")
        .update(await Bun.file(tarball).bytes())
        .digest("base64")
      integrities.set(name, `sha512-${digest}`)
    }

    await write(rootManifestPath, originalManifests[1])
    await write(path.join(root, "bunfig.toml"), '[install]\nlinker = "hoisted"\n')
    await write(manifestPath, originalManifests[0])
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
    await write(path.join(app, "package.json"), JSON.stringify({ scripts: { build: "bun render.ts" } }))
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
    await write(
      path.join(root, "capture-compile.ts"),
      `
      import { chmod } from "node:fs/promises"
      Bun.build = async (options) => {
        const map = options.files?.["opencode-web-ui.gen.ts"]
        if (typeof map === "string" && map.includes('"index.html":')) {
          await Bun.write("embedded-index.html", Bun.file("../app/dist/index.html"))
        }
        if (process.env.FIXTURE_OUTCOME === "error") process.exit(43)
        if (process.env.FIXTURE_OUTCOME === "TERM") process.kill(process.pid, "SIGTERM")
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
      },
      async lockState() {
        const info = await stat(lockPath)
        return { text: await Bun.file(lockPath).text(), inode: info.ino, modified: info.mtimeMs }
      },
      nativePayloads: () =>
        Promise.all(
          nativePackages.map(([, payload]) =>
            Bun.file(path.join(root, "node_modules", `fixture-${payload}-freebsd`, "payload.txt")).text(),
          ),
        ),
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
        const expected = input.outcome === "TERM" ? "SIGTERM" : input.outcome === "error" ? 43 : 0
        const actual = child.signalCode ?? exit
        if (actual !== expected)
          throw new Error(`Build fixture exited ${actual} (expected ${expected}):\n${stdout}${stderr}`)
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
