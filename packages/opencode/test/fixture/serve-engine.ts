import path from "node:path"

/** An engine of its own process on the database under `home`. Two of them share it, as a tab and the API do. */
export async function startEngine(home: string, config: string, extra: Record<string, string> = {}) {
  const env = { ...process.env }
  for (const key of Object.keys(env)) {
    // The test preload sets OPENCODE_DB=:memory:; both engines must share the one database file, as on a machine.
    if (
      key.startsWith("OPENCODE_CONFIG") ||
      key === "OPENCODE_TUI_CONFIG" ||
      key === "OPENCODE_SERVER_PASSWORD" ||
      key === "OPENCODE_DB"
    )
      delete env[key]
  }
  const child = Bun.spawn([process.execPath, "run", "src/boot.ts", "serve", "--hostname", "127.0.0.1", "--port", "0"], {
    cwd: path.resolve(import.meta.dir, "../.."),
    env: {
      ...env,
      HOME: home,
      XDG_CONFIG_HOME: path.join(home, "config"),
      XDG_DATA_HOME: path.join(home, "data"),
      XDG_CACHE_HOME: path.join(home, "cache"),
      XDG_STATE_HOME: path.join(home, "state"),
      OPENCODE_TOOLS_DATA_DIR: path.join(home, "tools"),
      OPENCODE_PLUGINS_DATA_DIR: path.join(home, "plugins"),
      OPENCODE_CONFIG: config,
      OPENCODE_DISABLE_PROJECT_CONFIG: "1",
      OPENCODE_DISABLE_AUTOUPDATE: "1",
      OPENCODE_EXPERIMENTAL_BACKGROUND_SUBAGENTS: "true",
      // Bun would keep its cache of our sources under `home`, and every snapshot of a project there would take seconds.
      BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0",
      OPENCODE_TEST_HOME: home,
      OPENCODE_TEST_MANAGED_CONFIG_DIR: path.join(home, "managed"),
      ...extra,
    },
    stdout: "pipe",
    stderr: "pipe",
  })
  const errors = new Response(child.stderr).text()
  const reader = child.stdout.getReader()
  const decoder = new TextDecoder()
  let output = ""
  while (true) {
    const next = await reader.read()
    if (next.done) throw new Error(`isolated server exited: ${await errors}`)
    output += decoder.decode(next.value)
    const match = output.match(/opencode server listening on (http:\/\/127\.0\.0\.1:\d+)/)
    if (match?.[1]) {
      reader.releaseLock()
      void child.stdout.pipeTo(new WritableStream())
      return { child, baseURL: match[1], errors }
    }
  }
}
