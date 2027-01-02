import path from "node:path"

/** Separate engines share the on-disk database under home, not the test preload's in-memory database. */
export async function startEngine(home: string, config: string) {
  const child = Bun.spawn([process.execPath, "run", "src/boot.ts", "serve", "--hostname", "127.0.0.1", "--port", "0"], {
    cwd: path.resolve(import.meta.dir, "../.."),
    env: {
      PATH: process.env.PATH,
      TMPDIR: process.env.TMPDIR,
      SHELL: "/bin/sh",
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
      OPENCODE_DISABLE_MODELS_FETCH: "1",
      OPENCODE_DISABLE_DEFAULT_PLUGINS: "1",
      OPENCODE_EXPERIMENTAL_BACKGROUND_SUBAGENTS: "true",
      BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0",
      OPENCODE_TEST_HOME: home,
      OPENCODE_TEST_MANAGED_CONFIG_DIR: path.join(home, "managed"),
    },
    stdout: "pipe",
    stderr: "pipe",
  })
  const errors = new Response(child.stderr).text()
  const reader = child.stdout.pipeThrough(new TextDecoderStream()).getReader()
  const startupBudget = 120_000
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    child.kill("SIGKILL")
  }, startupBudget)
  try {
    let output = ""
    while (true) {
      const next = await reader.read()
      if (next.done) {
        await child.exited
        const cause = timedOut ? `timed out after ${startupBudget} ms` : `exited (${child.signalCode ?? child.exitCode})`
        throw new Error(`isolated engine (${config}) ${cause} before publishing its listener\nstdout:\n${output}\nstderr:\n${await errors}`)
      }
      output += next.value
      const baseURL = /opencode server listening on (http:\/\/127\.0\.0\.1:\d+)\r?\n/.exec(output)?.[1]
      if (!baseURL) continue
      void (async () => { while (!(await reader.read()).done) {} })()
      return { child, baseURL, errors }
    }
  } catch (error) {
    child.kill("SIGKILL")
    await child.exited
    throw error
  } finally {
    clearTimeout(timer)
  }
}
