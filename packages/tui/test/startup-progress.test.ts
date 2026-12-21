import { expect, test } from "bun:test"
import { createStartupProgress } from "../src/context/startup-progress"

test("completing one concurrent span leaves the other visible", () => {
  const progress = createStartupProgress(() => {})
  try {
    const finishConfig = progress.start("Read configuration")
    const finishPlugins = progress.start("Initialize plugins")
    finishConfig("error")
    expect(progress.summary()).toContain("Initialize plugins")
    expect(progress.summary()).not.toContain("Read configuration")
    expect(progress.snapshot().recent[0]?.outcome).toBe("error")
    finishPlugins()
    expect(progress.summary()).toBeUndefined()
  } finally {
    progress.close()
  }
})

test("instant editing is not a usable frame; late spans do not reopen startup", () => {
  const progress = createStartupProgress(() => {})
  try {
    progress.markInstantEditable()
    expect(progress.snapshot()).toMatchObject({ instantEditable: true, usableFrame: false })
    const finish = progress.start("Load session")
    progress.markUsableFrame()
    finish()
    const start = { id: "worker-1", label: "Initialize plugins", phase: "start", at: Date.now() } as const
    progress.accept(start)
    expect(progress.snapshot()).toMatchObject({ usableFrame: true, active: [] })
    expect(progress.summary()).toBeUndefined()
  } finally {
    progress.close()
  }
})
