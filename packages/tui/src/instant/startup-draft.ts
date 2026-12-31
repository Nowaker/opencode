import fs from "node:fs"
import path from "node:path"
import { createHash, randomUUID } from "node:crypto"
import type { TuiComposerProfileRequest } from "@opencode-ai/plugin/tui"
import type { UserMessage } from "@opencode-ai/sdk/v2"

export type Profile = Omit<TuiComposerProfileRequest, "sessionID">
export type PromptOptions = NonNullable<UserMessage["promptOptions"]>
export type StartupDraft = {
  readonly version: 1
  readonly handoffID: string
  readonly phase: "offer" | "commit"
  readonly revision: number
  readonly sessionID: string | null
  readonly text: string
  readonly caret: number
  readonly draftID: string
  readonly submit: boolean
  readonly profile?: Profile
  readonly promptOptions?: PromptOptions
  /** The new session's title, and the model picked to write it; for the home screen only. */
  readonly title?: string
  readonly titleModel?: NonNullable<Profile["model"]>
}

type Receipt = Pick<StartupDraft, "version" | "handoffID" | "phase" | "revision"> & {
  readonly status: "accepted" | "conflict" | "unsupported"
}

export type Transfer = {
  readonly directory: string
  readonly sessionID: string | null
  /** When the loading screen first looked for a draft. */
  since?: number
  deadline?: number
  offer?: { readonly receipt: Receipt; readonly fingerprint: string }
  offerAcknowledged?: boolean
  /** The deadline has passed; `finished` follows once the prompt has heard of it. */
  expired?: boolean
  finished?: boolean
}

const REQUEST = "startup-draft.request.json"
const RECEIPT = "startup-draft.receipt.json"
const MAX_BYTES = 1024 * 1024
const RECHECK_MS = 200
// Before a first offer nobody can tell a person still typing in Vibeterm from a Vibeterm that is gone, so the wait for
// it is long, but not without end.
const SLOW_AFTER_MS = 60_000
const SLOW_RECHECK_MS = 2_000
const RECHECK_END_MS = 30 * 60_000
const HANDOVER_MS = 120_000

// Milliseconds that only go forward, whatever is done to the system's clock. A worker counts from its own start, so each
// thread's start is added.
export const clock = () => performance.timeOrigin + performance.now()

export function transfer(directory: string | undefined, sessionID: string | null): Transfer | undefined {
  if (!directory || !path.isAbsolute(directory)) return
  return { directory, sessionID }
}

// Whether Vibeterm may still replace the text of an accepted offer with what was typed there last. Until then an Enter
// would send the older text. It ends with the commit, once Vibeterm removes the directory, or for good at the deadline.
export function awaitsCommit(state: Transfer | undefined, now = clock()) {
  if (state?.offer?.receipt.status !== "accepted" || over(state, now)) return false
  return validDirectory(state.directory, process.getuid?.()) === true
}

function over(state: Transfer, now = clock()) {
  if (state.deadline !== undefined && state.deadline <= now) state.expired = true
  return state.finished === true || state.expired === true
}

// Only the current editor runs a watcher. Transferring it installs the new watcher before
// rereading the request, covering renames while there was no editor or watcher. macOS leaves some
// renames unreported, so the request file is also looked at until the handover ends, Vibeterm removes the directory, or
// half an hour has passed without an offer. A watcher that works goes on after that, since it costs nothing.
export function watchStartupDraft(
  state: Transfer | undefined,
  adopt: (draft: StartupDraft) => Receipt["status"],
  acknowledged: (draft: StartupDraft) => void,
  // An accepted offer ended without its commit, so the last text and Enter from Vibeterm never came, or a commit with an
  // Enter was refused or could not be acknowledged. Only the mounted prompt passes this: the loading screen leaves the
  // handover to it. `refused` is that commit.
  abandoned?: (refused?: StartupDraft) => void,
) {
  if (!state || state.finished) return
  if (over(state)) {
    abandon()
    return
  }
  const directory = state.directory
  const uid = process.getuid?.()
  const since = (state.since ??= Date.now())
  let open = true
  let watcher: fs.FSWatcher | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let recheck: ReturnType<typeof setInterval> | undefined
  let pace: number | undefined
  let seen: string | undefined

  function close() {
    open = false
    unwatch()
    clearTimeout(timer)
    clearInterval(recheck)
  }

  function end() {
    close()
    abandon()
  }

  function abandon() {
    if (!abandoned || !state?.offerAcknowledged || state.finished) return
    state.finished = true
    abandoned()
  }

  function unwatch() {
    watcher?.close()
    watcher = undefined
  }

  function receive() {
    if (!open || !state || state.finished) return
    if (over(state) || !validDirectory(directory, uid)) return end()
    // Taken before reading: a request that lands in between is read now and again, as a repeat, on the next recheck.
    seen = requestVersion(directory)
    let value: unknown
    try {
      value = readRequest(directory, uid)
    } catch (error) {
      // Read again on the next recheck: the failure can be a passing one.
      seen = undefined
      if (error instanceof Error) return
      throw error
    }
    const request = parse(value)
    if (!request) return
    const fingerprint = createHash("sha256").update(JSON.stringify(request)).digest("hex")
    const earlier = state.offer?.receipt
    const repeat = earlier?.handoffID === request.handoffID && earlier.phase === request.phase &&
      earlier.revision === request.revision && state.offer?.fingerprint === fingerprint
    const sameOffer = state.offerAcknowledged && earlier?.status === "accepted"
      && earlier.handoffID === request.handoffID && earlier.revision <= request.revision
    const status = repeat ? earlier.status
      : request.sessionID !== state.sessionID ? "conflict"
      : (request.phase === "offer" ? earlier !== undefined : !sameOffer) ? "conflict"
      : adopt(request)
    const receipt: Receipt = {
      version: 1, handoffID: request.handoffID, phase: request.phase, revision: request.revision, status,
    }
    if (request.phase === "offer" && !earlier) {
      state.offer = { receipt, fingerprint }
      state.deadline = clock() + HANDOVER_MS
      armRecheck()
      armDeadline(state.deadline)
    }
    if (request.phase === "commit") {
      state.finished = true
      close()
    }
    try {
      writeReceipt(directory, receipt)
    } catch (error) {
      // A lost acknowledgement must never authorize an inherited Enter.
      if (request.phase === "commit" && request.submit) abandoned?.(request)
      if (error instanceof Error) return
      throw error
    }
    if (request.phase === "offer" && status === "accepted") state.offerAcknowledged = true
    if (!repeat && status === "accepted") acknowledged(request)
    if (request.phase === "commit" && request.submit && status !== "accepted") abandoned?.(request)
  }

  function armRecheck() {
    const waited = Date.now() - since
    const next = state?.deadline !== undefined || waited < SLOW_AFTER_MS ? RECHECK_MS
      : waited < RECHECK_END_MS ? SLOW_RECHECK_MS : undefined
    if (next === undefined && !watcher) return close()
    if (next === pace) return
    pace = next
    clearInterval(recheck)
    if (next === undefined) return
    recheck = setInterval(look, next)
    recheck.unref()
  }

  function look() {
    const version = requestVersion(directory)
    if (version === undefined && !validDirectory(directory, uid)) return end()
    if (version !== undefined && version !== seen) receive()
    if (open) armRecheck()
  }

  function armDeadline(deadline: number) {
    timer = setTimeout(end, Math.max(0, deadline - clock()))
    timer.unref()
  }

  if (!validDirectory(directory, uid)) {
    abandon()
    return
  }
  try {
    watcher = fs.watch(directory, { persistent: false }, (event, name) => {
      if (event !== "rename") return
      if (name === REQUEST || name === null) receive()
      else if (!validDirectory(directory, uid)) end()
    })
    watcher.on("error", unwatch)
  } catch (error) {
    // Without a watcher the recheck below still finds every request.
    unwatch()
    if (!(error instanceof Error)) throw error
  }
  if (state.deadline !== undefined) armDeadline(state.deadline)
  receive()
  if (open) armRecheck()
  return close
}

// Each request is a new file renamed into place.
function requestVersion(directory: string) {
  try {
    const stat = fs.lstatSync(path.join(directory, REQUEST), { throwIfNoEntry: false })
    return stat && `${stat.ino}:${stat.mtimeMs}`
  } catch (error) {
    if (error instanceof Error) return
    throw error
  }
}

function validDirectory(directory: string, uid: number | undefined) {
  try {
    const stat = fs.lstatSync(directory, { throwIfNoEntry: false })
    return stat?.isDirectory() && (stat.mode & 0o077) === 0 && (uid === undefined || stat.uid === uid)
  } catch (error) {
    if (error instanceof Error) return false
    throw error
  }
}

function readRequest(directory: string, uid: number | undefined): unknown {
  const fd = fs.openSync(path.join(directory, REQUEST), fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK)
  try {
    const stat = fs.fstatSync(fd)
    if (!stat.isFile() || (stat.mode & 0o077) !== 0 || (uid !== undefined && stat.uid !== uid) || stat.size > MAX_BYTES) return
    const bytes = Buffer.alloc(stat.size + 1)
    const length = fs.readSync(fd, bytes, 0, bytes.length, 0)
    if (length !== stat.size) return
    return JSON.parse(bytes.subarray(0, length).toString("utf8"))
  } finally {
    fs.closeSync(fd)
  }
}

function writeReceipt(directory: string, receipt: Receipt) {
  const temp = path.join(directory, `.startup-draft.receipt.${randomUUID()}`)
  fs.writeFileSync(temp, JSON.stringify(receipt), { flag: "wx", mode: 0o600 })
  try {
    fs.renameSync(temp, path.join(directory, RECEIPT))
  } catch (error) {
    fs.rmSync(temp, { force: true })
    throw error
  }
}

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
const integer = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0
const field = (value: unknown, limit = 256): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= limit && value.trim() === value && !/[\x00-\x1f\x7f]/.test(value)

function selection(value: Record<string, unknown>) {
  const { agent, variant } = value
  if (agent !== undefined && !field(agent)) return
  if (variant !== undefined && variant !== null && !field(variant, 64)) return
  if (value.model === undefined) return { agent, variant }
  const chosen = model(value.model)
  return chosen && { agent, model: chosen, variant }
}

function model(value: unknown) {
  if (!record(value) || Object.keys(value).length !== 2 || !field(value.providerID) || value.providerID.includes("/") || !field(value.modelID)) return
  return { providerID: value.providerID, modelID: value.modelID }
}

function options(value: unknown): PromptOptions | undefined {
  if (!record(value) || Object.keys(value).some((key) => !["agent", "model", "variant", "priority", "autoSwitch", "autoReturn"].includes(key))) return
  const profile = selection(value)
  if (!profile || profile.variant === null) return
  const { priority, autoSwitch, autoReturn } = value
  if (priority !== undefined && priority !== "now" && priority !== "P0" && priority !== "P1" && priority !== "P2" && priority !== "P3") return
  if (autoSwitch !== undefined && autoSwitch !== "inherit" && autoSwitch !== "on" && autoSwitch !== "off") return
  if (autoReturn !== undefined && autoReturn !== "inherit" && autoReturn !== "on" && autoReturn !== "off") return
  return { ...profile, variant: profile.variant, priority, autoSwitch, autoReturn }
}

function parse(value: unknown): StartupDraft | undefined {
  if (!record(value)) return
  const { version, handoffID, phase, revision, sessionID, text, caret, draftID, submit } = value
  if (version !== 1 || (phase !== "offer" && phase !== "commit") || !field(handoffID) || !field(draftID)) return
  if (!integer(revision) || (sessionID !== null && !field(sessionID))) return
  if (typeof text !== "string" || !integer(caret) || caret > text.length || typeof submit !== "boolean" || (phase === "offer" && submit)) return
  const profile = record(value.profile) && Object.keys(value.profile).every((key) => ["agent", "model", "variant"].includes(key))
    ? selection(value.profile) : undefined
  if (value.profile !== undefined && !profile) return
  const promptOptions = options(value.promptOptions)
  if (value.promptOptions !== undefined && !promptOptions) return
  const { title } = value
  const titleModel = model(value.titleModel)
  if ((title !== undefined && typeof title !== "string") || (value.titleModel !== undefined && !titleModel)) return
  return { version, handoffID, phase, revision, sessionID, text, caret, draftID, submit, profile, promptOptions, title, titleModel }
}

export function sameDraft(a: StartupDraft, b: StartupDraft) {
  return a.text === b.text && a.draftID === b.draftID && JSON.stringify(a.profile) === JSON.stringify(b.profile)
    && JSON.stringify(a.promptOptions) === JSON.stringify(b.promptOptions)
    && a.title === b.title && JSON.stringify(a.titleModel) === JSON.stringify(b.titleModel)
}
