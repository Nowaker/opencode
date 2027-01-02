import { expect, spyOn, test } from "bun:test"
import fs from "fs/promises"
import path from "path"
import { pathToFileURL } from "url"
import { tmpdir } from "../../fixture/fixture"
import { createTuiPluginApi } from "../../fixture/tui-plugin"
import { mockTuiRuntime } from "../../fixture/tui-runtime"

const { TuiPluginRuntime } = await import("../../../src/plugin/tui/runtime")

test("runs onDispose callbacks with aborted signal and is idempotent", async () => {
  await using tmp = await tmpdir({
    init: async (dir) => {
      const file = path.join(dir, "plugin.ts")
      const spec = pathToFileURL(file).href
      const marker = path.join(dir, "marker.txt")

      await Bun.write(
        file,
        `export default {
  id: "demo.lifecycle",
  tui: async (api, options) => {
    api.event.on("event.test", () => {})
    api.route.register([{ name: "lifecycle.route", render: () => null }])
    api.lifecycle.onDispose(async () => {
      const prev = await Bun.file(options.marker).text().catch(() => "")
      await Bun.write(options.marker, prev + "custom\\n")
    })
    api.lifecycle.onDispose(async () => {
      const prev = await Bun.file(options.marker).text().catch(() => "")
      await Bun.write(options.marker, prev + "aborted:" + String(api.lifecycle.signal.aborted) + "\\n")
    })
  },
}
`,
      )

      return { spec, marker }
    },
  })

  const { config, restore } = mockTuiRuntime(tmp.path, [[tmp.extra.spec, { marker: tmp.extra.marker }]])

  try {
    await TuiPluginRuntime.init({ api: createTuiPluginApi(), config })
    await TuiPluginRuntime.dispose()

    const marker = await fs.readFile(tmp.extra.marker, "utf8")
    expect(marker).toContain("custom")
    expect(marker).toContain("aborted:true")

    // second dispose is a no-op
    await TuiPluginRuntime.dispose()
    const after = await fs.readFile(tmp.extra.marker, "utf8")
    expect(after).toBe(marker)
  } finally {
    await TuiPluginRuntime.dispose()
    restore()
  }
})

test("stops a plugin's activity observer on dispose and accepts none afterwards", async () => {
  await using tmp = await tmpdir({
    init: async (dir) => {
      const file = path.join(dir, "plugin.ts")
      await Bun.write(
        file,
        `export default {
  id: "demo.activity",
  tui: async (api) => {
    api.activity.observe(() => {})
    api.lifecycle.onDispose(() => { api.activity.observe(() => {}) })
  },
}
`,
      )
      return pathToFileURL(file).href
    },
  })
  const { config, restore } = mockTuiRuntime(tmp.path, [tmp.extra])
  const listeners = new Set<unknown>()
  const observed: unknown[] = []

  try {
    await TuiPluginRuntime.init({
      api: {
        ...createTuiPluginApi(),
        activity: {
          observe(listener) {
            observed.push(listener)
            listeners.add(listener)
            return () => listeners.delete(listener)
          },
        },
      },
      config,
    })
    expect(listeners.size).toBe(1)
    await TuiPluginRuntime.dispose()
    expect(listeners.size).toBe(0)
    expect(observed).toHaveLength(1)
  } finally {
    await TuiPluginRuntime.dispose()
    restore()
  }
})

test("rolls back failed plugin and continues loading next", async () => {
  await using tmp = await tmpdir({
    init: async (dir) => {
      const bad = path.join(dir, "bad-plugin.ts")
      const good = path.join(dir, "good-plugin.ts")
      const badSpec = pathToFileURL(bad).href
      const goodSpec = pathToFileURL(good).href
      const badMarker = path.join(dir, "bad-cleanup.txt")
      const goodMarker = path.join(dir, "good-called.txt")

      await Bun.write(
        bad,
        `export default {
  id: "demo.bad",
  tui: async (api, options) => {
    api.route.register([{ name: "bad.route", render: () => null }])
    api.lifecycle.onDispose(async () => {
      await Bun.write(options.bad_marker, "cleaned")
    })
    throw new Error("bad plugin")
  },
}
`,
      )

      await Bun.write(
        good,
        `export default {
  id: "demo.good",
  tui: async (_api, options) => {
    await Bun.write(options.good_marker, "called")
  },
}
`,
      )

      return { badSpec, goodSpec, badMarker, goodMarker }
    },
  })

  const { config, restore } = mockTuiRuntime(tmp.path, [
    [tmp.extra.badSpec, { bad_marker: tmp.extra.badMarker }],
    [tmp.extra.goodSpec, { good_marker: tmp.extra.goodMarker }],
  ])

  try {
    await TuiPluginRuntime.init({ api: createTuiPluginApi(), config })
    // bad plugin's onDispose ran during rollback
    await expect(fs.readFile(tmp.extra.badMarker, "utf8")).resolves.toBe("cleaned")
    // good plugin still loaded
    await expect(fs.readFile(tmp.extra.goodMarker, "utf8")).resolves.toBe("called")
  } finally {
    await TuiPluginRuntime.dispose()
    restore()
  }
})

test("assigns sequential slot ids scoped to plugin", async () => {
  await using tmp = await tmpdir({
    init: async (dir) => {
      const file = path.join(dir, "slot-plugin.ts")
      const spec = pathToFileURL(file).href
      const marker = path.join(dir, "slot-setup.txt")

      await Bun.write(
        file,
        `import fs from "fs"

const mark = (label) => {
  fs.appendFileSync(${JSON.stringify(marker)}, label + "\\n")
}

export default {
  id: "demo.slot",
  tui: async (api) => {
    const one = api.slots.register({
      id: 1,
      setup: () => { mark("one") },
      slots: { home_logo() { return null } },
    })
    const two = api.slots.register({
      id: 2,
      setup: () => { mark("two") },
      slots: { home_bottom() { return null } },
    })
    mark("id:" + one)
    mark("id:" + two)
  },
}
`,
      )

      return { spec, marker }
    },
  })

  const { config, restore } = mockTuiRuntime(tmp.path, [tmp.extra.spec])
  const err = spyOn(console, "error").mockImplementation(() => {})

  try {
    await TuiPluginRuntime.init({ api: createTuiPluginApi(), config })

    const marker = await fs.readFile(tmp.extra.marker, "utf8")
    expect(marker).toContain("one")
    expect(marker).toContain("two")
    expect(marker).toContain("id:demo.slot")
    expect(marker).toContain("id:demo.slot:1")

    // no initialization failures
    const hit = err.mock.calls.find(
      (item) => typeof item[0] === "string" && item[0].includes("failed to initialize tui plugin"),
    )
    expect(hit).toBeUndefined()
  } finally {
    await TuiPluginRuntime.dispose()
    err.mockRestore()
    restore()
  }
})

test(
  "times out hanging plugin cleanup on dispose",
  async () => {
    await using tmp = await tmpdir({
      init: async (dir) => {
        const file = path.join(dir, "timeout-plugin.ts")
        const spec = pathToFileURL(file).href

        await Bun.write(
          file,
          `export default {
  id: "demo.timeout",
  tui: async (api) => {
    api.lifecycle.onDispose(() => new Promise(() => {}))
  },
}
`,
        )

        return { spec }
      },
    })

    const { config, restore } = mockTuiRuntime(tmp.path, [tmp.extra.spec])

    try {
      await TuiPluginRuntime.init({ api: createTuiPluginApi(), config, disposeTimeoutMs: 25 })

      const done = await new Promise<string>((resolve) => {
        const timer = setTimeout(() => resolve("timeout"), 500)
        void TuiPluginRuntime.dispose().then(() => {
          clearTimeout(timer)
          resolve("done")
        })
      })
      expect(done).toBe("done")
    } finally {
      await TuiPluginRuntime.dispose()
      restore()
    }
  },
  { timeout: 15000 },
)

test("a plugin's session options source reaches the host and is unregistered when the plugin unloads", async () => {
  await using tmp = await tmpdir({
    init: async (dir) => {
      const file = path.join(dir, "plugin.ts")
      await Bun.write(
        file,
        `export default {
  id: "demo.options",
  tui: async (api) => {
    api.sessionOptions.register({ read: async () => ({ sessionID: null, rows: [] }) })
  },
}
`,
      )
      return { spec: pathToFileURL(file).href }
    },
  })

  const { config, restore } = mockTuiRuntime(tmp.path, [tmp.extra.spec])
  const registered: unknown[] = []
  const state = { removed: 0 }
  const api = {
    ...createTuiPluginApi(),
    sessionOptions: {
      register: (source: unknown) => {
        registered.push(source)
        return () => {
          state.removed++
        }
      },
    },
  }
  try {
    await TuiPluginRuntime.init({ api, config })
    expect(registered).toHaveLength(1)
    expect(state.removed).toBe(0)
    await TuiPluginRuntime.dispose()
    expect(state.removed).toBe(1)
  } finally {
    await TuiPluginRuntime.dispose()
    restore()
  }
})

test("a plugin's turn error words reach the host and are unregistered when the plugin unloads", async () => {
  await using tmp = await tmpdir({
    init: async (dir) => {
      const file = path.join(dir, "plugin.ts")
      await Bun.write(
        file,
        `export default {
  id: "demo.turn-errors",
  tui: async (api) => {
    api.turnErrors.register({ describe: () => ({ title: "", details: () => "" }) })
  },
}
`,
      )
      return { spec: pathToFileURL(file).href }
    },
  })

  const { config, restore } = mockTuiRuntime(tmp.path, [tmp.extra.spec])
  const registered: unknown[] = []
  const state = { removed: 0 }
  const api = {
    ...createTuiPluginApi(),
    turnErrors: {
      register: (source: unknown) => {
        registered.push(source)
        return () => {
          state.removed++
        }
      },
    },
  }
  try {
    await TuiPluginRuntime.init({ api, config })
    expect(registered).toHaveLength(1)
    expect(state.removed).toBe(0)
    await TuiPluginRuntime.dispose()
    expect(state.removed).toBe(1)
  } finally {
    await TuiPluginRuntime.dispose()
    restore()
  }
})

test("a questions source is removed when its plugin is disposed", async () => {
  await using tmp = await tmpdir({
    init: async (dir) => {
      const file = path.join(dir, "plugin.ts")
      await Bun.write(
        file,
        `export default {
  id: "demo.questions",
  tui: async (api) => {
    api.questions.register({ watch: () => () => {} })
  },
}
`,
      )
      return { spec: pathToFileURL(file).href }
    },
  })

  const { config, restore } = mockTuiRuntime(tmp.path, [tmp.extra.spec])
  const registered: unknown[] = []
  const state = { removed: 0 }
  const api = {
    ...createTuiPluginApi(),
    questions: {
      register: (source: unknown) => {
        registered.push(source)
        return () => {
          state.removed++
        }
      },
    },
  }
  try {
    await TuiPluginRuntime.init({ api, config })
    expect(registered).toHaveLength(1)
    expect(state.removed).toBe(0)
    await TuiPluginRuntime.dispose()
    expect(state.removed).toBe(1)
  } finally {
    await TuiPluginRuntime.dispose()
    restore()
  }
})

test.each([
  {
    name: "is removed although a cleanup of the plugin hangs",
    tui: `api.questions.register({ watch: () => () => {} })
    api.lifecycle.onDispose(() => new Promise(() => {}))`,
  },
  {
    name: "is removed although it was registered only after the plugin had ended",
    tui: `api.lifecycle.signal.addEventListener("abort", () => setTimeout(() => {
      api.questions.register({ watch: () => () => {} })
      ended.resolve()
    }))`,
  },
])("what a plugin registered $name", async ({ tui }) => {
  const ended = Promise.withResolvers<void>()
  const key = `lifecycle_${crypto.randomUUID()}`
  Reflect.set(globalThis, key, ended)
  await using tmp = await tmpdir({
    init: async (dir) => {
      const file = path.join(dir, "plugin.ts")
      await Bun.write(
        file,
        `const ended = globalThis[${JSON.stringify(key)}]
export default {
  id: "demo.leftovers",
  tui: async (api) => {
    ${tui}
  },
}
`,
      )
      return { spec: pathToFileURL(file).href }
    },
  })
  const { config, restore } = mockTuiRuntime(tmp.path, [tmp.extra.spec])
  const count = { registered: 0, removed: 0 }
  const api = {
    ...createTuiPluginApi(),
    questions: {
      register: () => {
        count.registered++
        return () => void count.removed++
      },
    },
  }
  try {
    await TuiPluginRuntime.init({ api, config, disposeTimeoutMs: 25 })
    await TuiPluginRuntime.dispose()
    if (tui.includes("ended")) await ended.promise
    expect(count).toEqual({ registered: 1, removed: 1 })
  } finally {
    Reflect.deleteProperty(globalThis, key)
    await TuiPluginRuntime.dispose()
    restore()
  }
})

test("a sound pack registered only after the plugin had ended does not replace the one of a new start", async () => {
  const ended = Promise.withResolvers<void>()
  const key = `lifecycle_${crypto.randomUUID()}`
  Reflect.set(globalThis, key, ended)
  await using tmp = await tmpdir({
    init: async (dir) => {
      const file = path.join(dir, "plugin.ts")
      await Bun.write(
        file,
        `const ended = globalThis[${JSON.stringify(key)}]
export default {
  id: "demo.sounds",
  tui: async (api) => {
    const register = (name) => api.attention.soundboard.registerPack({ id: "demo.pack", name, sounds: {} })
    register("while it ran")
    api.lifecycle.signal.addEventListener("abort", () => setTimeout(() => {
      register("after its end")
      ended.resolve()
    }))
  },
}
`,
      )
      return { spec: pathToFileURL(file).href }
    },
  })
  const { config, restore } = mockTuiRuntime(tmp.path, [tmp.extra.spec])
  const registered: (string | undefined)[] = []
  const api = createTuiPluginApi({
    attention: {
      soundboard: {
        registerPack: (pack) => {
          registered.push(pack.name)
          return () => {}
        },
      },
    },
  })
  try {
    await TuiPluginRuntime.init({ api, config })
    await TuiPluginRuntime.dispose()
    await ended.promise
    expect(registered).toEqual(["while it ran"])
  } finally {
    Reflect.deleteProperty(globalThis, key)
    await TuiPluginRuntime.dispose()
    restore()
  }
})
