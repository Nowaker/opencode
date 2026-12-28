import { afterAll, beforeEach, expect, mock, setDefaultTimeout, test } from "bun:test"
import path from "node:path"
import { withPrompt, type PromptRig } from "../fixture/prompt-app"
import { directory, json } from "../fixture/tui-sdk"

// The first test in the file also pays for starting the whole app.
setDefaultTimeout(60_000)

const opened: string[] = []
const copied: string[] = []
mock.module("@opencode-ai/core/open", () => ({
  openUrl: async (url: string) => {
    opened.push(url)
  },
}))
const { default: SidebarFooter } = await import("../../src/feature-plugins/sidebar/footer")
const { default: HomeFooter } = await import("../../src/feature-plugins/home/footer")

beforeEach(() => {
  opened.length = 0
  copied.length = 0
})
afterAll(() => mock.restore())

const branch = "fix/a-branch-name-that-is-too-long-for-one-row"
const root = path.dirname(path.dirname(directory))
const shown = path.relative(root, directory)

async function withFooter(options: { open: boolean; home?: boolean; url?: string; page?: object }, body: (rig: PromptRig) => Promise<void>) {
  await withPrompt(body, {
    width: 160,
    home: options.home,
    plugins: [SidebarFooter, HomeFooter],
    config: { path_display: { roots: [root], open_branch: options.open } },
    clipboard: { write: async (text) => void copied.push(text) },
    fetch: (url) => {
      if (url.pathname === "/vcs") return json({ branch })
      if (url.pathname === "/vcs/branch-page") return json({ branch, remote: "origin", url: options.url, ...options.page })
    },
  })
}

async function click(rig: PromptRig, needle: string) {
  const rows = (await rig.settle()).split("\n")
  const row = rows.findLastIndex((line) => line.includes(needle))
  if (row === -1) throw new Error(`"${needle}" is not on screen:\n${rows.join("\n")}`)
  await rig.click(rows[row].lastIndexOf(needle) + 1, row)
  return rig.settle()
}

test("the sidebar shows the path below its root, copies it whole, and opens the branch on its forge", async () => {
  const url = "https://gitlab.com/group/project/-/tree/fix/a-branch"
  await withFooter({ open: true, url }, async (rig) => {
    await click(rig, `${shown}:`)
    expect(copied).toEqual([directory])
    expect(opened).toEqual([])
    // Also from the second row of the wrapped text.
    await click(rig, "too-long")
    expect(opened).toEqual([url])
    expect(copied).toEqual([directory])
  })
})

test("the home screen opens the branch too, and says when its remote has no page for it", async () => {
  await withFooter({ open: true, home: true }, async (rig) => {
    const frame = await click(rig, "too-long")
    expect(frame).toContain("origin has no page for")
    expect(opened).toEqual([])
    expect(copied).toEqual([])
  })
})

test("a checkout that moved to another branch opens nothing", async () => {
  const page = { branch: "other", url: "https://gitlab.com/group/project/-/tree/other" }
  await withFooter({ open: true, home: true, page }, async (rig) => {
    expect(await click(rig, "too-long")).toContain("is on other now")
    expect(opened).toEqual([])
  })
})

test("a remote on what looks like an SSH alias says so", async () => {
  await withFooter({ open: true, home: true, page: { alias: "work" } }, async (rig) => {
    expect(await click(rig, "too-long")).toContain("work looks like an SSH alias")
    expect(opened).toEqual([])
  })
})

test("without path_display.open_branch the branch copies the directory", async () => {
  await withFooter({ open: false, url: "https://gitlab.com/x" }, async (rig) => {
    await click(rig, "too-long")
    expect(copied).toEqual([directory])
    expect(opened).toEqual([])
  })
})
