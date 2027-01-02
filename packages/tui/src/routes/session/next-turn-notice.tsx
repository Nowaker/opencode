import type { RGBA } from "@opentui/core"
import { useRenderer } from "@opentui/solid"
import { createSignal, Show } from "solid-js"
import { useLocal } from "../../context/local"
import { useTheme } from "../../context/theme"
import { modelLabel, type NextTurnProfile } from "../../component/prompt/next-turn"
import { SplitBorder } from "../../ui/border"
import { markOwnIds } from "../../ui/id-click"
import { createFooterLayout, FooterDetails, type FooterDetail } from "./message-footer"

// The next-turn override in the transcript, for the person only: never part of what the model reads. `pending` is
// drawn below the last entry from the owner's state while the override waits, and goes when the owner drops it;
// `applied` draws the owner's own record that a turn used it, which stays where the owner wrote it.
export function NextTurnNotice(props: {
  kind: "pending" | "applied"
  profile: NextTurnProfile
  /** The agent the prompt asked for and the one the turn ran on, when the owner's record says: the engine can swap them. */
  requested?: string
  ran?: string
  id?: string
  visible?: boolean
  time?: string
  /** `undefined` keeps the legacy profile detail; `false` omits a configured detail that does not apply. */
  footer?: {
    readonly square?: RGBA
    readonly agent?: FooterDetail | false
    readonly model?: FooterDetail | false
    readonly variant?: FooterDetail | false
    readonly trailing: readonly FooterDetail[]
  }
}) {
  const local = useLocal()
  const renderer = useRenderer()
  const { theme } = useTheme()
  // tui.json agent_display.notices names the agent; with 'none' an agent override shows as 'Agent changed'.
  const asked = () => props.profile.agent ?? props.requested
  const swapped = () => {
    const from = asked()
    if (!from || !props.ran || props.ran === from) return
    const label = local.agent.label(from, "notices")
    return label !== undefined && label === local.agent.label(props.ran, "notices") ? undefined : props.ran
  }
  const agent = () => swapped() ?? props.profile.agent
  const color = () => {
    const name = agent()
    return name ? local.agent.color(name) : theme.textMuted
  }
  const title = () => {
    const from = asked()
    const label = from && local.agent.label(from, "notices")
    const ran = swapped()
    if (!ran) return props.profile.agent ? (label ?? "Agent changed") : "Session's agent"
    if (!label) return props.profile.agent ? "Another agent than the one asked for" : "Another agent than the session's"
    return `${local.agent.label(ran, "notices")} (${props.profile.agent ? "asked for" : "session's agent"}: ${label})`
  }
  const details = () => {
    const footer = props.footer
    if (!footer) return []
    const legacy = modelLabel({ ...props.profile, ...(footer.variant !== undefined && { variant: undefined }) })
    const model = footer.model ?? { text: legacy ?? "session's model", fg: legacy ? theme.text : theme.textMuted }
    const variant = footer.variant ?? (footer.model !== undefined && props.ran === undefined && props.profile.variant
      ? { text: `${props.profile.variant} variant`, fg: theme.text }
      : false)
    return [footer.agent ?? { text: title(), fg: color(), bold: !!agent() }, model, variant, ...footer.trailing]
      .filter((detail) => detail !== false)
  }
  const [footerWidth, setFooterWidth] = createSignal(0)
  const appliedFooter = () => props.kind === "applied" ? props.footer : undefined
  const wrapped = createFooterLayout(renderer, () => {
    const footer = appliedFooter()
    return footer && { square: !!footer.square, details: details() }
  }, footerWidth)

  return (
    <box id={props.id} visible={props.visible ?? true} marginTop={1} flexShrink={0}>
      <box border={["left"]} borderColor={color()} customBorderChars={SplitBorder.customBorderChars}>
        <box paddingTop={1} paddingBottom={1} paddingLeft={2} backgroundColor={theme.backgroundPanel} flexShrink={0}>
          <text fg={theme.textMuted}>
            {props.kind === "pending" ? "Next turn override · waiting for the next turn" : "Next turn override used"}
            {props.time ? ` · ${props.time}` : ""}
          </text>
          <Show
            when={appliedFooter()}
            fallback={
              <text fg={theme.text}>
                <span style={{ fg: color(), bold: !!agent() }}>
                  {title()}
                </span>
                <span style={{ fg: theme.textMuted }}> · </span>
                <span style={{ fg: modelLabel(props.profile) ? theme.text : theme.textMuted }}>{modelLabel(props.profile) ?? "session's model"}</span>
              </text>
            }
          >
            {(footer) => (
              <Show when={details().length}>
                <box
                  onSizeChange={function () {
                    setFooterWidth(this.width)
                  }}
                >
                  <text ref={markOwnIds} fg={theme.textMuted}>
                    <FooterDetails square={footer().square} details={wrapped()?.details ?? []} />
                  </text>
                </box>
              </Show>
            )}
          </Show>
          <Show when={props.kind === "pending"}>
            <text fg={theme.textMuted}>
              Only you see this. The next turn runs on it, then the session's own choice comes back.
            </text>
          </Show>
        </box>
      </box>
    </box>
  )
}
