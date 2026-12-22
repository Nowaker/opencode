import { ErrorReport } from "../../../src/observability/error-report"

// Run by error-report.test.ts in its own process, so the hooks it installs and the exits it causes are its own.
const [scenario = "", spoolDir = ""] = process.argv.slice(2)
// Another reporter following the same protocol, as Vibeterm's plugin reporter does: it rethrows when it is the
// first reporter and nobody else handles rejections.
const marked = Object.assign(
  (reason: unknown) => {
    const listeners = process.listeners("unhandledRejection")
    const reporters = listeners.filter((listener) => ErrorReport.REPORTER_LISTENER in listener)
    if (reporters.length !== listeners.length || reporters[0] !== marked) return
    ;(globalThis as Record<symbol, { rethrowing: Set<unknown> } | undefined>)[Symbol.for("vibeterm.error-reporter.shared")]?.rethrowing.add(reason)
    throw reason
  },
  { [ErrorReport.REPORTER_LISTENER]: true },
)

if (scenario.startsWith("other-reporter-first")) process.on("unhandledRejection", marked)
const installed = ErrorReport.install({
  component: "fixture",
  version: "0.0.0-test",
  spoolDir,
  listen: scenario !== "burst",
  post: async () => 503,
})
if (!installed) {
  process.stdout.write("not installed\n")
  process.exit(3)
}
if (scenario === "other-reporter-after") process.on("unhandledRejection", marked)

switch (scenario) {
  case "uncaught":
    setTimeout(() => {
      throw new Error(`uncaught in ${process.env.HOME}/project`)
    }, 1)
    break
  case "rejection":
  case "other-reporter-first":
  case "other-reporter-after":
    void Promise.reject(new TypeError("rejected", { cause: new Error("root cause") }))
    break
  case "handled-uncaught":
    process.on("uncaughtException", () => {})
    setTimeout(() => {
      throw new Error("survived uncaught")
    }, 1)
    setTimeout(() => process.exit(0), 50)
    break
  case "handled-rejection":
    process.on("unhandledRejection", () => {})
    void Promise.reject(new Error("survived"))
    setTimeout(() => process.exit(0), 50)
    break
  case "burst":
    for (let index = 0; index < ErrorReport.MAX_EVENTS_PER_MINUTE + 5; index++)
      ErrorReport.capture(new Error(`burst ${index}`), "generic", false)
    break
}
