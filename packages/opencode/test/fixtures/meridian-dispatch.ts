// Run by test/provider/meridian-dispatch.test.ts in a child process, since the Meridian allowlists are read once when the
// module loads: with only the preservation allowlist (strict), or only the attribution allowlist (older tools).
import { rejects, strictEqual } from "node:assert"
import { MeridianRouting } from "../../src/provider/meridian-routing"

const header = "x-meridian-cybersec-preservation"
const transportURL = "http://127.0.0.1:3457/v1/messages"
const otherURL = "http://127.0.0.1:3460/v1/messages"
const unlistedURL = "http://127.0.0.1:3461/v1/messages"
const body = JSON.stringify({ model: "claude-opus-5-5", output_config: { effort: "high" } })

function capture() {
  const seen: Headers[] = []
  const fetch = async (_input: RequestInfo | URL, init?: RequestInit) => {
    seen.push(new Headers(init?.headers))
    return new Response(null, { status: 200 })
  }
  return { seen, fetch: fetch as typeof globalThis.fetch }
}

function transport(input: { restricted?: boolean; fenced?: boolean; url?: string }): MeridianRouting.Transport {
  return {
    type: "claude",
    endpoint: new URL(input.url ?? transportURL),
    wireModel: "claude-opus-5-5",
    restricted: input.restricted ?? false,
    fence: input.fenced ? { effort: "high", singleDispatch: true, dispatch: (send) => send() } : undefined,
  }
}

// With the preservation allowlist (tools that hand it) the allowlist alone decides, attribution off as by default.
const strict: [string, () => Promise<void>][] = [
  ["an allowlisted transport endpoint gets the preference from wrapFetch", async () => {
    const { seen, fetch } = capture()
    const send = MeridianRouting.dispatchFetch(fetch, { transport: transport({}), preservation: "off" })
    await send(transportURL, { method: "POST", body })
    strictEqual(seen[0]?.get(header), "off")
  }],
  ["a request to another allowlisted base keeps the preference while a transport names another endpoint", async () => {
    const { seen, fetch } = capture()
    const send = MeridianRouting.dispatchFetch(fetch, { transport: transport({}), preservation: "on" })
    await send(otherURL, { method: "POST", body })
    strictEqual(seen[0]?.get(header), "on")
    strictEqual(seen[0]?.has("x-meridian-client"), false)
  }],
  ["a transport endpoint the allowlist does not name gets no preference, and a fenced dispatch to it blocks", async () => {
    const { seen, fetch } = capture()
    const plain = MeridianRouting.dispatchFetch(fetch, { transport: transport({ url: unlistedURL }), preservation: "on" })
    await plain(unlistedURL, { method: "POST", body })
    strictEqual(seen[0]?.has(header), false)
    const fenced = MeridianRouting.dispatchFetch(fetch, { transport: transport({ url: unlistedURL, fenced: true }), preservation: "on" })
    await rejects(fenced(unlistedURL, { method: "POST", body }), MeridianRouting.DispatchBlocked)
    strictEqual(seen.length, 1)
  }],
  ["a restricted transport's own request carries no preservation header", async () => {
    const { seen, fetch } = capture()
    const send = MeridianRouting.dispatchFetch(fetch, { transport: transport({ restricted: true }), preservation: "on" })
    await send(transportURL, { method: "POST", body, headers: { "x-meridian-require": "restricted" } })
    strictEqual(seen.length, 1)
    strictEqual(seen[0]?.has(header), false)
  }],
  ["a fenced request to the transport that cannot preserve is blocked before dispatch", async () => {
    const { seen, fetch } = capture()
    const send = MeridianRouting.dispatchFetch(fetch, { transport: transport({ restricted: true, fenced: true }), preservation: "off" })
    await rejects(send(transportURL, { method: "POST", body, headers: { "x-meridian-require": "restricted" } }), MeridianRouting.DispatchBlocked)
    strictEqual(seen.length, 0)
  }],
]

// Without it (a tab launched by older tools) the transport endpoint keeps its earlier answer, so nothing newly blocks.
const fallback: [string, () => Promise<void>][] = [
  ["without a preservation allowlist a transport endpoint still gets the preference, fenced too", async () => {
    const { seen, fetch } = capture()
    const fenced = MeridianRouting.dispatchFetch(fetch, { transport: transport({ url: unlistedURL, fenced: true }), preservation: "on" })
    await fenced(unlistedURL, { method: "POST", body })
    strictEqual(seen[0]?.get(header), "on")
  }],
  ["without a preservation allowlist another base gets the preference where attribution allows it", async () => {
    const { seen, fetch } = capture()
    const send = MeridianRouting.dispatchFetch(fetch, { transport: transport({}), preservation: "on" })
    await send(otherURL, { method: "POST", body })
    strictEqual(seen[0]?.get(header), "on")
  }],
]

const scenarios = process.env.VIBETERM_MERIDIAN_PRESERVATION_ENDPOINTS === undefined ? fallback : strict

for (const [name, run] of scenarios) {
  await run()
  console.log(`ok - ${name}`)
}
