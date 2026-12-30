// Preloaded into a real opencode: the startup editor's worker cannot start, so the main thread reads the keyboard.
const Native = globalThis.Worker
globalThis.Worker = new Proxy(Native, {
  construct(target, args: ConstructorParameters<typeof Worker>) {
    if (/[\\/]instant[\\/]worker\.[jt]s$/.test(String(args[0]))) throw new Error("no startup editor worker in this test")
    return new target(...args)
  },
})
