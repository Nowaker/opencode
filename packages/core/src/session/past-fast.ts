/**
 * Claude fast mode messages from before opencode recorded which model ran.
 *
 * Meridian did not pass the fast speed on, so each of them ran at regular speed
 * while opencode priced it at the fast rate, twice the regular one. The stored
 * messages stay as they are: only what is shown goes through this rule, so
 * opencode never saves the corrected values back.
 *
 * A message counts only when it was created before `PAST_FAST_BEFORE_MS`, came
 * from the provider behind Meridian, and its price is exactly double the regular
 * one at the rates below, the rates of that time, never a catalog's current
 * ones. At exactly the regular price its stored cost was corrected since: it
 * keeps that price and still gets the model that ran. The price is compared with the message's tokens, which are those of its
 * last step, so a message of several steps isn't recognized and stays as stored.
 *
 * This is a copy of `_lib/effective-model/past-fast.ts` in Vibeterm's
 * opencode-tools. Both run the same `past-fast-cases.json`: change them together.
 */

/** Regular price in USD per million tokens, by the fast model asked for. */
const PAST_FAST_RATES = {
  "claude-opus-5-5-fast": { ran: "claude-opus-5-5", input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
  "claude-opus-5-fast": { ran: "claude-opus-5", input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
} as const
const PAST_FAST_PROVIDER = "anthropic"

/**
 * Messages created from this time on are never assumed to be regular. It lies
 * before the first Meridian code that could pass the fast speed on (written
 * 2026-12-26 23:06 UTC) and before any opencode that prices a step by the speed
 * it ran at, so "exactly double" can only be the overcharge, and the regular
 * price only a correction of it.
 *
 * 0 switches the rule off; so does anything that isn't a time. Set it in
 * opencode-tools too: the steps are in `_lib/effective-model/README.md` there.
 */
export const PAST_FAST_BEFORE_MS: number = Date.parse("2026-12-26T23:00:00Z")

/** How far a stored price may be from double or regular: rounding, far below one token. */
const PAST_FAST_TOLERANCE_USD = 1e-9

type StoredFields = Readonly<Record<string, unknown>>

const fields = (value: unknown): StoredFields =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? (value as StoredFields) : {}
const count = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0
const named = (value: unknown): boolean => typeof value === "string" && value !== ""

/** The model and regular price of a message charged double for `asked`, or corrected since. */
function regular(
  asked: unknown,
  priced: StoredFields,
): { readonly effectiveModelID: string; readonly cost: number } | null {
  if (typeof asked !== "string" || !Object.hasOwn(PAST_FAST_RATES, asked)) return null
  const { cost } = priced
  if (!count(cost) || cost <= PAST_FAST_TOLERANCE_USD || named(priced["effectiveModelID"])) return null
  const rate = PAST_FAST_RATES[asked as keyof typeof PAST_FAST_RATES]
  const tokens = fields(priced["tokens"]),
    cache = fields(tokens["cache"])
  const { input, output, reasoning } = tokens,
    { read, write } = cache
  if (!count(input) || !count(output) || !count(reasoning) || !count(read) || !count(write)) return null
  const usd =
    (input * rate.input + (output + reasoning) * rate.output + read * rate.cacheRead + write * rate.cacheWrite) / 1e6
  if (Math.abs(cost - 2 * usd) <= PAST_FAST_TOLERANCE_USD) return { effectiveModelID: rate.ran, cost: cost / 2 }
  return Math.abs(cost - usd) <= PAST_FAST_TOLERANCE_USD ? { effectiveModelID: rate.ran, cost } : null
}

function regularMessage(message: StoredFields, before: number | null) {
  if (message["role"] !== "assistant" || message["providerID"] !== PAST_FAST_PROVIDER) return null
  const created = fields(message["time"])["created"]
  if (!count(before) || !count(created) || created === 0 || created >= before) return null
  return regular(message["modelID"], message)
}

/** A stored message's data as it ran: with `effectiveModelID` and the regular price for a past fast one, else unchanged. */
export function messageAsItRan<T extends StoredFields>(message: T, before: number | null = PAST_FAST_BEFORE_MS): T {
  const ran = regularMessage(message, before)
  return ran === null ? message : { ...message, ...ran }
}
