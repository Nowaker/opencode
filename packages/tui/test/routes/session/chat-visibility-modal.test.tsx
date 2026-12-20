import { expect, test } from "bun:test"
import {
  DialogTranscriptFilter,
  type TranscriptFilterControls,
} from "../../../src/routes/session/dialog-transcript-filter"
import { TranscriptFilter } from "../../../src/routes/session/transcript-filter"
import { createTranscriptVisibility } from "../../../src/routes/session/transcript-visibility"
import { withPrompt, type PromptRig } from "../../fixture/prompt-app"

const SPACE = " "
const UP = "\x1b[A"
const END = "\x1b[F"
const ENTER = "\r"

function visibility() {
  const session = createTranscriptVisibility().session(
    "ses_modal",
    () => TranscriptFilter.resolve({}, { get: (_key, fallback) => fallback }),
    () => undefined,
  )
  const controls: TranscriptFilterControls = {
    selection: session.selection,
    thinking: session.thinkingMode,
    toolsMode: session.toolsMode,
    toggleKind: session.toggleKind,
    toggleName(kind, name, pin) {
      if (kind !== "tools") return
      if (name === undefined) return session.toggleOther({ kind, pin: pin ?? [] })
      session.toggleName({ kind, name })
    },
    cycleThinking: () => session.patch({ thinking: session.thinkingMode() === "header" ? "compact" : "header" }),
    cycleTools: () => session.patch({ tools_mode: session.toolsMode() === "all" ? "important" : "all" }),
  }
  return { session, controls }
}

function locate(frame: string, label: string) {
  const lines = frame.split("\n")
  const y = lines.findIndex((line) => line.includes(label))
  if (y < 0) throw new Error(`Could not find ${label} in:\n${frame}`)
  return { x: lines[y].indexOf(label), y }
}

async function click(rig: PromptRig, label: string) {
  const cell = locate(rig.frame(), label)
  await rig.click(cell.x + 1, cell.y)
}

test("an expanded group above the cursor does not redirect Space or move Close", async () => {
  await withPrompt(
    async (rig) => {
      const model = visibility()
      rig.api.ui.dialog.replace(() => <DialogTranscriptFilter sessionID="ses_modal" controls={model.controls} />)
      const closedAt = locate(await rig.settle(), "enter close")

      await click(rig, "[x] Tool calls")
      expect(model.session.selection().tools.shown).toBe(false)
      model.session.toggleKind("file_actions")
      await rig.settle()
      await rig.press(SPACE)

      expect(model.session.selection().tools.shown).toBe(true)
      expect(model.session.selection().file_actions.shown).toBe(false)
      expect(locate(rig.frame(), "enter close")).toEqual(closedAt)
    },
    { width: 80, height: 48 },
  )
}, 15_000)

test("keyboard reaches footer actions from a short viewport without submitting on Enter", async () => {
  await withPrompt(
    async (rig) => {
      const model = visibility()
      const saved: string[] = []
      rig.api.ui.dialog.replace(() => (
        <DialogTranscriptFilter
          sessionID="ses_modal"
          controls={model.controls}
          save={<text>Save status</text>}
          saveActions={[
            { id: "project", label: "Save to Project", disabled: true, run: () => saved.push("project") },
            { id: "session", label: "Save to Session", run: () => saved.push("session") },
          ]}
        />
      ))
      await rig.settle()

      await rig.press(END)
      expect(rig.frame()).toContain("Save to Session")
      await rig.press(SPACE)
      await rig.press(UP)
      await rig.press(SPACE)
      await rig.press(ENTER)

      expect(saved).toEqual(["session"])
      expect(rig.frame()).not.toContain("Chat visibility")
    },
    { width: 40, height: 24 },
  )
}, 15_000)
