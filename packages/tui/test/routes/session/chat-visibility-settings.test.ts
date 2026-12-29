import { expect, test } from "bun:test"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import {
  readChatVisibilitySettings,
  saveChatVisibilitySettings,
} from "../../../src/routes/session/chat-visibility-settings"
import type { ChatVisibilitySave } from "../../../src/routes/session/chat-visibility-settings"

const sessionId = "ses_chat_visibility_fixture"
const request = {
  sessionId,
  scope: "session",
  token: "fixture-token",
  requestId: "save-1",
  changes: { thinking: { value: null, revision: 3 }, "tools.only.server.query": { value: false, revision: 0 } },
} as const satisfies ChatVisibilitySave

async function fixture(script: string | undefined, run: (directory: string) => Promise<void>) {
  const directory = await mkdtemp(path.join(tmpdir(), "chat-visibility-"))
  const command = path.join(directory, "vibeterm-chat-visibility")
  const previousCommand = process.env.VIBETERM_CHAT_VISIBILITY_COMMAND
  const previousPath = process.env.PATH
  try {
    if (script !== undefined) await writeFile(command, `#!${process.execPath}\n${script}\n`, { mode: 0o700 })
    process.env.VIBETERM_CHAT_VISIBILITY_COMMAND = command
    process.env.PATH = directory
    await run(directory)
  } finally {
    if (previousCommand === undefined) delete process.env.VIBETERM_CHAT_VISIBILITY_COMMAND
    if (previousCommand !== undefined) process.env.VIBETERM_CHAT_VISIBILITY_COMMAND = previousCommand
    if (previousPath === undefined) delete process.env.PATH
    if (previousPath !== undefined) process.env.PATH = previousPath
    await rm(directory, { recursive: true, force: true })
  }
}

const readResponse = {
  version: 1,
  status: "ok",
  fields: {
    thinking: { value: "header", source: "global" },
    "tools.only.server.query": { value: false, source: "session" },
  },
  scopes: {
    session: { label: "This session", token: "fixture-token", leaves: { thinking: { value: null, revision: 3 } } },
    project: { reason: "no_verified_catalog_project" },
    category: { reason: "no_enclosing_workspace_category" },
    global: { label: "Global", token: "global-token", leaves: { thinking: { value: "header", revision: 8 } } },
  },
} as const

const readScript = `
const input = JSON.parse(await Bun.stdin.text());
if (process.argv.length !== 2 || input.version !== 1 || input.op !== "read" || input.sessionId !== "ses_chat_visibility_fixture") process.exit(2);
console.log(JSON.stringify(${JSON.stringify(readResponse)}));
`

test("an absent PATH capability leaves visibility defaults available to the caller", async () => {
  await fixture(undefined, async () => {
    delete process.env.VIBETERM_CHAT_VISIBILITY_COMMAND
    expect(await readChatVisibilitySettings(sessionId)).toEqual({
      status: "unavailable",
      reason: "command_unavailable",
    })
  })
})

test("a read tells how long a save may take, and a save waits that long and 2 seconds more", async () => {
  const slow = `
const input = JSON.parse(await Bun.stdin.text());
if (input.op === "read") console.log(JSON.stringify({ ...${JSON.stringify(readResponse)}, saveLimitMs: 25_000 }));
else console.log(JSON.stringify({ version: 1, status: "saved", requestId: input.requestId }));
`
  await fixture(slow, async () => {
    expect(await readChatVisibilitySettings(sessionId)).toMatchObject({ status: "ok", saveLimitMs: 25_000 })
    // Starting the command alone takes longer than this limit; only the 2 seconds on top let it answer.
    expect(await saveChatVisibilitySettings(request, 1)).toEqual({ status: "saved", requestId: "save-1" })
  })
}, 15_000)

test("a save has longer than a read, and a refusal names the machine that can't be reached", async () => {
  const slow = `
const input = JSON.parse(await Bun.stdin.text());
setTimeout(() => console.log(JSON.stringify({ version: 1, status: "unavailable", reason: "master_unreachable", machine: "m4max" })), 2_300);
`
  await fixture(slow, async () => {
    expect(await saveChatVisibilitySettings(request)).toEqual({ status: "unavailable", reason: "master_unreachable", machine: "m4max" })
    expect(await readChatVisibilitySettings(sessionId)).toEqual({ status: "unavailable", reason: "timeout" })
  })
}, 15_000)

test("a relative override does not fall back to a working PATH capability", async () => {
  await fixture(readScript, async () => {
    process.env.VIBETERM_CHAT_VISIBILITY_COMMAND = "vibeterm-chat-visibility"
    expect(await readChatVisibilitySettings(sessionId)).toEqual({ status: "unavailable", reason: "invalid_command" })
  })
})

test("an absolute override with shell metacharacters runs literally with only bridge environment", async () => {
  const script = `
if (process.env.VIBETERM_SETTINGS !== "/fixture/settings.yaml" || !process.env.PATH ||
    "CHAT_VISIBILITY_FIXTURE_SECRET" in process.env || "VIBETERM_CHAT_VISIBILITY_COMMAND" in process.env) process.exit(3);
${readScript}`
  await fixture(undefined, async (directory) => {
    const command = path.join(directory, "bridge ; literal")
    await writeFile(command, `#!${process.execPath}\n${script}\n`, { mode: 0o700 })
    const settings = process.env.VIBETERM_SETTINGS
    const secret = process.env.CHAT_VISIBILITY_FIXTURE_SECRET
    try {
      process.env.VIBETERM_CHAT_VISIBILITY_COMMAND = command
      process.env.VIBETERM_SETTINGS = "/fixture/settings.yaml"
      process.env.CHAT_VISIBILITY_FIXTURE_SECRET = "synthetic"
      expect(await readChatVisibilitySettings(sessionId)).toMatchObject({ status: "ok" })
    } finally {
      if (settings === undefined) delete process.env.VIBETERM_SETTINGS
      else process.env.VIBETERM_SETTINGS = settings
      if (secret === undefined) delete process.env.CHAT_VISIBILITY_FIXTURE_SECRET
      else process.env.CHAT_VISIBILITY_FIXTURE_SECRET = secret
    }
  })
})

test("v1 PATH read preserves effective sources, tombstones and unavailable scope reasons", async () => {
  await fixture(readScript, async () => {
    delete process.env.VIBETERM_CHAT_VISIBILITY_COMMAND
    const result = await readChatVisibilitySettings(sessionId)
    expect(result).toEqual({ status: "ok", fields: readResponse.fields, scopes: readResponse.scopes })
  })
})

test.each([0, 2])("an unsupported peer at version %i falls back", async (version) => {
  await fixture(`console.log(JSON.stringify(${JSON.stringify({ ...readResponse, version })}));`, async () => {
    expect(await readChatVisibilitySettings(sessionId)).toEqual({
      status: "unavailable",
      reason: "unsupported_version",
    })
  })
})

test("malformed leaves in an otherwise compatible read fall back", async () => {
  const scopes = {
    ...readResponse.scopes,
    session: { ...readResponse.scopes.session, leaves: { thinking: { value: null, revision: 0 } } },
  }
  await fixture(`console.log(JSON.stringify(${JSON.stringify({ ...readResponse, scopes })}));`, async () => {
    expect(await readChatVisibilitySettings(sessionId)).toEqual({ status: "unavailable", reason: "invalid_response" })
  })
})

const saveScript = `
const input = JSON.parse(await Bun.stdin.text());
if (process.argv.length !== 2 || input.version !== 1 || input.op !== "save" || input.sessionId !== "ses_chat_visibility_fixture" || input.scope !== "session" || input.token !== "fixture-token" || input.requestId !== "save-1") process.exit(2);
if (Object.keys(input.changes).length !== 2 || input.changes.thinking?.value !== null || input.changes.thinking?.revision !== 3 || input.changes["tools.only.server.query"]?.value !== false) process.exit(3);
`

test("only a matching v1 acknowledgement confirms a sparse save", async () => {
  await fixture(
    `${saveScript} console.log(JSON.stringify({ version: 1, status: "saved", requestId: input.requestId }));`,
    async () => {
      expect(await saveChatVisibilitySettings(request)).toEqual({ status: "saved", requestId: "save-1" })
    },
  )
})

test("a v1 save conflict names the stale leaves without confirming a write", async () => {
  const script = `${saveScript} console.log(JSON.stringify(input.changes["tools.only.server.query"].revision === 0
    ? { version: 1, status: "conflict", fields: ["tools.only.server.query"] }
    : { version: 1, status: "saved", requestId: input.requestId }));`
  await fixture(script, async () => {
    expect(await saveChatVisibilitySettings(request)).toEqual({
      status: "conflict",
      fields: ["tools.only.server.query"],
    })
  })
})

test.each([
  [
    "wrong acknowledgement ID",
    `console.log('{"version":1,"status":"saved","requestId":"other"}');`,
    "invalid_response",
  ],
  ["malformed JSON", `console.log('{');`, "invalid_response"],
  ["oversized stdout", `console.log('x'.repeat(2 * 1024 * 1024));`, "output_limit"],
  ["hung peer", `setInterval(() => {}, 1000);`, "timeout"],
  [
    "unknown durable outcome",
    `console.log('{"version":1,"status":"unavailable","reason":"unknown_outcome"}');`,
    "unknown_outcome",
  ],
])("a save with %s remains uncertain and retains the retry ID", async (_name, script, reason) => {
  await fixture(`${saveScript} ${script}`, async () => {
    expect(await saveChatVisibilitySettings(request, 2_000)).toEqual({ status: "uncertain", reason, requestId: "save-1" })
  })
})
