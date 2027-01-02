import { TextBuffer, TextBufferView, type CliRenderer, type RGBA } from "@opentui/core"
import type { AssistantMessage, Provider, UserMessage } from "@opencode-ai/sdk/v2"
import { createMemo, For, Show, untrack } from "solid-js"
import { TuiConfig } from "../../config"
import { useTheme } from "../../context/theme"
import { Locale, type DateTimeFormat } from "../../util/locale"
import * as Model from "../../util/model"
import { overruledProfile } from "./prompt-delivery"

/** What a message was sent with or ran on. Only what is known: an absent field shows nothing. */
export type FooterProfile = {
  agent?: string
  model?: { providerID: string; modelID: string; variant?: string }
  variant?: string
}
type ProfileElement = "agent" | "model" | "variant"
type Shows<Element extends TuiConfig.FooterElement> = (element: Element) => boolean
type Colors = { text: RGBA; textMuted: RGBA }

/** One detail of a footer; `asked` is what it replaced, crossed out before it, and `time` the time in its text. */
export type FooterDetail = { text: string; fg: RGBA; asked?: string; time?: string; bold?: boolean }

/** The agent, model and variant of a message, as every footer in the transcript names them. */
export function profileDetails(
  profile: FooterProfile & { asked?: FooterProfile },
  shows: Shows<ProfileElement>,
  names: { agent: (name: string) => string | undefined; model: (model: { providerID: string; modelID: string }) => string },
  theme: Colors,
): FooterDetail[] {
  const agent = profile.agent && shows("agent") ? names.agent(profile.agent) : undefined
  const asked = agent && profile.asked?.agent ? names.agent(profile.asked.agent) : undefined
  const route = shows("model") ? profile.model : undefined
  const earlierRoute = profile.asked?.model
  const model = route && names.model(route)
  const askedModel = route && earlierRoute && names.model(earlierRoute)
  const sameLabel = route && earlierRoute && model === askedModel &&
    (route.providerID !== earlierRoute.providerID || route.modelID !== earlierRoute.modelID)
  const variant = shows("variant") ? profile.variant || profile.model?.variant : undefined
  const askedVariant = profile.asked?.variant
  return [
    agent && { text: agent, fg: theme.text, ...(asked !== agent && { asked }) },
    model && (sameLabel
      ? {
          text: `${route.providerID}/${route.modelID}`,
          fg: theme.textMuted,
          asked: `${earlierRoute.providerID}/${earlierRoute.modelID}`,
        }
      : { text: model, fg: theme.textMuted, ...(askedModel !== model && { asked: askedModel }) }),
    variant && { text: variant, fg: theme.textMuted, ...(askedVariant !== variant && { asked: askedVariant }) },
  ].flatMap((detail) => (detail ? [detail] : []))
}

export function stepProfile(step: AssistantMessage): FooterProfile {
  return { agent: step.agent, model: { providerID: step.providerID, modelID: Model.recordedModelID(step) }, variant: step.variant }
}

/** The profile a prompt asked for and the one it ran on, where what `shows` leaves of them differs. */
export function overruledDetail(
  message: UserMessage,
  step: AssistantMessage,
  shows: Shows<ProfileElement>,
  names: {
    agent: (name: string) => string | undefined
    providers: ReadonlyMap<string, Provider>
    model: TuiConfig.Info["model_label"]
  },
  theme: Colors,
): FooterDetail | undefined {
  const profiles = overruledProfile(message, step)
  if (!profiles) return
  const both = (agent: (name: string) => string | undefined, style: TuiConfig.Info["model_label"]) => {
    const name = (profile: typeof profiles.asked) =>
      profileDetails(
        { agent: profile.agent, model: profile, variant: profile.variant },
        shows,
        { agent, model: (model) => Model.label(names.providers, model.providerID, model.modelID, style) },
        theme,
      )
        .map((detail) => detail.text)
        .join(" · ")
    return { asked: name(profiles.asked), ran: name(profiles.ran) }
  }
  // Shortened or hidden agent names can leave no visible difference; the full ones are it. Or else it is the provider,
  // which only a model's ID names.
  const shown = [both(names.agent, names.model), both(Locale.titlecase, names.model), both(names.agent, "id")].find(
    (name) => name.asked && name.ran && name.asked !== name.ran,
  )
  return shown && { text: shown.ran, fg: theme.text, asked: shown.asked }
}

/**
 * Selects a profile element for a row that named it before `footer` reached that row: it stays until tui.json sets the
 * element, which then decides.
 */
export function unlessOff<Element extends TuiConfig.FooterElement>(
  config: Pick<TuiConfig.Info, "footer" | "timestamps" | "turn_timing">,
  shows: Shows<Element>,
): Shows<Element> {
  return (element) => !TuiConfig.footerConfigured(config, element, "user") || shows(element)
}

// A prompt read sooner than this did not wait: every turn takes a few seconds to start.
const PROMPT_WAIT_MS = 10_000

/** The step that took a prompt in: when, and how long after the prompt was sent. */
export type PromptRead = { midTurn: boolean; at: number; waited: number }

/**
 * What follows the profile in a prompt's footer: when it was sent, then when a step read it and after how long, its
 * machine and its ID. Without a time or a wait, only a read inside a running turn is worth a word.
 */
export function promptDetails(
  input: { created: number; time?: string; read?: PromptRead; machine?: string; id: string; format?: DateTimeFormat },
  shows: Shows<"time" | "duration" | "machine" | "message_id">,
  theme: Colors,
): FooterDetail[] {
  const { created, read } = input
  const time = shows("time")
  const sent = time ? (input.time ?? Locale.todayTimeOrDateFirst(created, input.format)) : undefined
  const readAt = read && time ? Locale.timeAfter(read.at, created, input.format) : undefined
  const reading = read && [
    read.midTurn ? "read mid-turn" : "turn started",
    readAt,
    shows("duration") && read.waited >= PROMPT_WAIT_MS && `after ${Locale.duration(read.waited)}`,
  ].flatMap((word) => word || [])
  return [
    { text: sent, time: sent },
    { text: reading && (reading.length > 1 || read.midTurn) && reading.join(" "), time: readAt },
    { text: shows("machine") && input.machine && `@${input.machine}` },
    { text: shows("message_id") && input.id },
  ].flatMap(({ text, time }) => (text ? [{ text, fg: theme.textMuted, time }] : []))
}

/** The spans of a footer, inside its `<text>`: the agent's square, if any, and the details. */
export function FooterDetails(props: { square?: RGBA; details: readonly FooterDetail[] }) {
  const { theme } = useTheme()
  return (
    <>
      <Show when={props.square}>
        {(color) => (
          <>
            <span style={{ fg: color() }}>▣ </span>{" "}
          </>
        )}
      </Show>
      <For each={props.details}>
        {(detail, index) => (
          <>
            <Show when={index() > 0}>
              <span style={{ fg: theme.textMuted }}> · </span>
            </Show>
            <Show when={detail.asked}>
              <span style={{ fg: theme.textMuted, strikethrough: true }}>{detail.asked}</span>
              <span style={{ fg: theme.textMuted }}>{" → "}</span>
            </Show>
            <span style={{ fg: detail.fg, bold: detail.bold }}>{detail.text}</span>
          </>
        )}
      </For>
    </>
  )
}

type FooterLayout = { readonly badge?: string; readonly square: boolean; readonly details: readonly FooterDetail[] }

export function createFooterLayout(renderer: CliRenderer, footer: () => FooterLayout | undefined, width: () => number) {
  const key = createMemo(() => {
    const current = footer()
    if (!current || width() <= 0) return
    return JSON.stringify([width(), current.badge, current.square, current.details.map(({ text, asked, time }) => [text, asked, time])])
  })
  const layout = createMemo(() => {
    if (key() === undefined) return
    return untrack(() => {
      const current = footer()
      return current && wrapFooter(renderer, current, width())
    })
  })
  return createMemo<{ rows: number; details: readonly FooterDetail[] } | undefined>((previous) => {
    const current = footer()
    const measured = layout()
    if (!current) return
    const rows = measured?.rows ?? 1
    const details = current.details.map((detail, index) => {
      const text = measured?.details[index]?.text ?? detail.text
      const prior = previous?.details[index]
      return prior &&
        prior.text === text && prior.asked === detail.asked && prior.fg === detail.fg &&
        prior.bold === detail.bold && prior.time === detail.time
        ? prior
        : { ...detail, text }
    })
    if (
      previous?.rows === rows &&
      previous.details.length === details.length &&
      details.every((detail, index) => detail === previous.details[index])
    ) return previous
    return { rows, details }
  })
}

/**
 * A prompt's footer as its `<text>` wraps it at `width`: the rows it takes, and its details with each time on one row.
 * Word wrap also breaks after ":" and "-" and has no way to hold a run together, so a time it would split starts a row.
 */
function wrapFooter(
  renderer: CliRenderer,
  footer: FooterLayout,
  width: number,
) {
  const buffer = TextBuffer.create(renderer.widthMethod)
  const view = TextBufferView.create(buffer)
  view.setWrapMode("word")
  const rows = (text: string) => {
    buffer.setText(text)
    return view.measureForDimensions(width, 1)?.lineCount ?? 1
  }
  const lead = (footer.badge ? ` ${footer.badge}  ` : "") + (footer.square ? "▣  " : "")
  const wrapped = footer.details.reduce<{ text: string; details: FooterDetail[] }>(
    (done, detail) => {
      const before = done.text + (done.details.length ? " · " : "") + (detail.asked ? `${detail.asked} → ` : "")
      const at = detail.time ? detail.text.indexOf(detail.time) : -1
      const start = before + detail.text.slice(0, at)
      const split =
        !!detail.time && at >= 0 && Bun.stringWidth(detail.time) <= width && rows(start + detail.time[0]) < rows(start + detail.time)
      const text = split ? `${detail.text.slice(0, at)}\n${detail.text.slice(at)}` : detail.text
      return { text: before + text, details: [...done.details, { ...detail, text }] }
    },
    { text: lead, details: [] },
  )
  const result = { details: wrapped.details, rows: rows(wrapped.text) }
  view.destroy()
  buffer.destroy()
  return result
}
