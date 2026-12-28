import { createMemo, createSignal, For, Show, type JSX } from "solid-js"
import { MouseButton, type MouseEvent, type TextRenderable } from "@opentui/core"
import { useRenderer } from "@opentui/solid"
import type { Part } from "@opencode-ai/sdk/v2"
import { splitVibetermHead } from "@opencode-ai/core/util/vibeterm-head"
import { useClipboard } from "../../context/clipboard"
import { useTheme } from "../../context/theme"
import { toolInputColors } from "../../theme/tool-code"
import { SplitBorder } from "../../ui/border"
import { copyText, onClick } from "../../ui/click"
import { COLLAPSE_HINT, markCollapsed } from "../../ui/collapsed-copy"
import { idUnder } from "../../ui/id-click"
import { useToast } from "../../ui/toast"
import { yamlSegments } from "../../util/message-blocks"
import { isAutomatedVtCall, isTransportVtCall } from "../../util/content-class/deliveries"
import { parseProvenanceBlock, provenanceView } from "../../util/vibeterm-provenance"
import { queuedPromptBody } from "./prompt-delivery"

// What the session-wide toggle last chose, and the sections opened or closed one at a time since, by
// text part ID. They last until opencode exits.
const [all, setAll] = createSignal(false)
const [overrides, setOverrides] = createSignal<Record<string, boolean>>({})

export const provenanceAll = all

export function provenanceExpanded(partID: string) {
  return overrides()[partID] ?? all()
}

export function setProvenance(partID: string, open: boolean) {
  setOverrides((prev) => ({ ...prev, [partID]: open }))
}

export function toggleAllProvenance() {
  setOverrides({})
  setAll((prev) => !prev)
}

export function messageProvenance(parts: Part[]) {
  return parts.flatMap((part) => {
    if (part.type !== "text" || part.synthetic) return []
    const view = provenanceView(part)
    return view ? [{ id: part.id, ...view }] : []
  })
}

export type VibetermHead = NonNullable<ReturnType<typeof vibetermHead>>

// The Vibeterm blocks a user message starts with, apart from the prompt they wrap. They come from
// the first text part the user sees; `body` is everything else that message shows. `full` is the
// stored delivery record, present only while it still describes the part: its fields, and the full
// message body when the record's text differs from what the model was sent by more than line endings.
// A prompt a person queued through vibeterm-api reads as their prompt: the section shows no fields
// until opened, and opens to the stored record or, without one, to its own block.
export function vibetermHead(parts: Part[]) {
  const texts = parts.flatMap((part) => (part.type === "text" && !part.synthetic ? [part] : []))
  const first = texts[0]
  if (!first) return
  const split = splitVibetermHead(first.text)
  if (!split) return
  const queued = queuedPromptBody(first.text, split)
  const body = queued ?? split.body
  const view = provenanceView(first)
  const full = view && splitVibetermHead(view.fullText)
  const fullBody = full && ((queued === undefined ? undefined : queuedPromptBody(view.fullText, full)) ?? full.body)
  const record = full && {
    head: full.head,
    fields: full.fields,
    count: view.provenance.entries.length,
    body: fullBody?.replace(/\r\n/g, "\n") === body.replace(/\r\n/g, "\n") ? undefined : fullBody,
  }
  return {
    id: first.id,
    head: split.head,
    /** The first text without its blocks; `body` adds the later texts. */
    lead: body,
    fields: queued === undefined ? split.fields : "",
    body: [body, ...texts.slice(1).map((part) => part.text)].filter(Boolean).join("\n\n"),
    full:
      record ??
      (queued !== undefined
        ? {
            head: split.head,
            fields: split.fields,
            count: parseProvenanceBlock(split.head)?.length ?? 0,
            body: undefined,
          }
        : undefined),
  }
}

// What a click on the section reveals: the stored record, when it renders other field lines or
// carries a body of its own. A record that shows nothing more offers no expander, in the section or
// in the message's actions, yet it still supplies the blocks a right click copies.
export function provenanceExpansion(head: VibetermHead) {
  const full = head.full
  if (full && (full.fields !== head.fields || full.body !== undefined)) return full
}

const BLOCK = /\[vibeterm_metadata\]\r?\n[\s\S]*?\r?\n\[\/vibeterm_metadata\]/g

// What wrote a delivery: the `call:` of its opening block, else its `source:`, as Tools' transcript
// readers take it. A transport (a prompt relayed through vibeterm-api) passes on to the block it
// carries, when the head holds one.
function deliveryCall(head: VibetermHead) {
  let call: string | undefined
  for (const block of (head.full?.head ?? head.head).match(BLOCK) ?? []) {
    const entries = parseProvenanceBlock(block) ?? []
    const found =
      entries.find((entry) => entry.key === "call" && entry.value.kind === "scalar") ??
      entries.find((entry) => entry.key === "source" && entry.value.kind === "scalar")
    if (found?.value.kind !== "scalar") break
    call = found.value.value
    if (!isTransportVtCall(call)) break
  }
  return call
}

// Whether a delivery is one of Vibeterm's machine deliveries (a hand-off, a scheduled wake-up, a
// tool's notice), per the shared list. A person's answer or paste, and any call the list does not
// know, is not.
export function machineDelivery(head: VibetermHead) {
  const call = deliveryCall(head)
  return call !== undefined && isAutomatedVtCall(call)
}

// The top of a delivered message: its Vibeterm fields with the tag lines hidden, under a bar in the
// Vibeterm color. It hovers and takes clicks apart from the prompt below it, so a click here never
// opens the message's actions. A click opens the full record when it shows more than the section
// already does, an ID still takes its own click, and a right click copies the blocks.
export function VibetermSection(props: { head: VibetermHead; children?: JSX.Element }) {
  const { theme, vibeterm } = useTheme()
  const renderer = useRenderer()
  const clipboard = useClipboard()
  const toast = useToast()
  const [hover, setHover] = createSignal(false)
  const expansion = createMemo(() => provenanceExpansion(props.head))
  const expanded = () => provenanceExpanded(props.head.id) ? expansion() : undefined
  const fields = createMemo(() => yamlSegments(expanded()?.fields ?? props.head.fields))
  const colors = createMemo(() => toolInputColors(theme))
  const hint = () =>
    expanded()
      ? `▾ ${COLLAPSE_HINT}`
      : `▸ ${expansion()?.count} ${expansion()?.count === 1 ? "field" : "fields"} in the full record · Click to expand`
  // The fields stand for what a click on the section shows; with none shown, the hint does.
  const collapsed = () => {
    const found = expanded() ? undefined : expansion()
    if (!found) return
    const full = found.body === undefined ? found.fields : `${found.fields}\n\nFull message as delivered\n${found.body}`
    const shown = new Set(props.head.fields.split("\n"))
    return { full, hiddenLines: full.split("\n").filter((line) => line && !shown.has(line)).length }
  }
  const click = onClick((event: MouseEvent) => {
    if (idUnder(renderer.currentRenderBuffer, event)) return
    event.stopPropagation()
    if (expansion()) setProvenance(props.head.id, !expanded())
  })
  return (
    <box border={["left"]} borderColor={vibeterm()} customBorderChars={SplitBorder.customBorderChars}>
      <box
        onMouseOver={() => setHover(true)}
        onMouseOut={() => setHover(false)}
        onMouseDown={(event: MouseEvent) => {
          click.onMouseDown(event)
          if (event.button !== MouseButton.RIGHT || renderer.getSelection()?.getSelectedText()) return
          event.preventDefault()
          event.stopPropagation()
          copyText(clipboard, toast.show, props.head.full?.head ?? props.head.head, "Vibeterm metadata")
        }}
        onMouseUp={click.onMouseUp}
        paddingTop={1}
        paddingBottom={1}
        paddingLeft={2}
        backgroundColor={hover() ? theme.backgroundElement : theme.backgroundPanel}
        flexShrink={0}
      >
        <Show when={fields().length}>
          <text fg={theme.text} ref={(target: TextRenderable) => markCollapsed(target, collapsed)}>
            <For each={fields()}>{(segment) => <span style={{ fg: colors()[segment.kind] }}>{segment.text}</span>}</For>
          </text>
        </Show>
        <Show when={expanded()?.body !== undefined}>
          <text fg={theme.textMuted} marginTop={1}>
            Full message as delivered
          </text>
          {props.children}
        </Show>
        <Show when={expansion()}>
          <text
            fg={theme.textMuted}
            ref={(target: TextRenderable) =>
              markCollapsed(target, () => ({ hint: hint(), ...(fields().length ? {} : collapsed()) }))
            }
          >
            {hint()}
          </text>
        </Show>
      </box>
    </box>
  )
}
