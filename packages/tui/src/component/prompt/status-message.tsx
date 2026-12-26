import { TextAttributes, type RGBA } from "@opentui/core"
import { createMemo, createSignal } from "solid-js"
import { useClipboard } from "../../context/clipboard"
import { useTheme } from "../../context/theme"
import { useBindings } from "../../keymap"
import { copyText, onClick } from "../../ui/click"
import { useDialog } from "../../ui/dialog"
import { DialogDocument } from "../../ui/dialog-document"
import { useToast } from "../../ui/toast"
import { stringWidth, truncate } from "../../util/tool-input"

// A message in the status row under the prompt, on one line. It asks for the cells its text needs and gives up the ones
// its row lacks; what is left then ends in an ellipsis, underlines under the pointer, and a click opens the message
// whole. A message shown whole takes no clicks. `full` is the message `text` stands in for, when that is a shorter one.
// `short` is shown instead of a cut `text`.
// The parent lays it out in a row. Give the parent a minimum width, not this: Yoga leaves an item unshrunk at its own.
export function StatusMessage(props: { title: string; text: string; full?: string; short?: string; fg: RGBA }) {
  const dialog = useDialog()
  // The click reads these, not the props: a conditional prop makes a new memo at every read, and one made in an event
  // handler has no owner, so it lives on and throws once the row's <Show> is gone.
  const message = createMemo(() => props.full ?? props.text)
  const standsIn = createMemo(() => message() !== props.text)
  const line = createMemo(() => {
    const text = props.text.replace(/\s+/g, " ").trim()
    return standsIn() ? `${text}…` : text
  })
  const [width, setWidth] = createSignal(Infinity)
  const [hover, setHover] = createSignal(false)
  const shown = createMemo(() => truncate(props.short && stringWidth(line()) > width() ? props.short : line(), width()))
  const opens = createMemo(() => standsIn() || shown() !== line())
  return (
    <box
      // Not a width: setting one turns flexShrink off (@opentui/core Renderable), and the text would overrun the row.
      flexBasis={stringWidth(line())}
      flexShrink={1}
      onSizeChange={function () {
        setWidth(this.width)
      }}
      onMouseOver={() => setHover(true)}
      onMouseOut={() => setHover(false)}
      {...onClick(() => {
        if (!opens()) return
        // Read now: the row can change or go away while the dialog is open.
        const title = props.title
        const text = message()
        dialog.replace(() => <DialogStatusMessage title={title} message={text} />)
      })}
    >
      <text fg={props.fg} wrapMode="none" attributes={hover() && opens() ? TextAttributes.UNDERLINE : 0}>
        {shown()}
      </text>
    </box>
  )
}

// A control in the status row, drawn like the focused button of a dialog.
export function StatusButton(props: { label: string; onPress: () => void }) {
  const { theme } = useTheme()
  return (
    <box
      flexShrink={0}
      paddingLeft={1}
      paddingRight={1}
      backgroundColor={theme.primary}
      {...onClick(() => props.onPress())}
    >
      <text fg={theme.selectedListItemText} wrapMode="none">
        {props.label}
      </text>
    </box>
  )
}

function DialogStatusMessage(props: { title: string; message: string }) {
  const dialog = useDialog()
  const clipboard = useClipboard()
  const toast = useToast()
  const { theme } = useTheme()
  const copy = () => {
    copyText(clipboard, toast.show, props.message, "message")
    dialog.clear()
  }
  useBindings(() => ({
    bindings: [{ key: "return", desc: "Copy message", group: "Dialog", cmd: copy }],
  }))
  return (
    <DialogDocument
      title={props.title}
      about={undefined}
      footer={
        <box flexDirection="row" justifyContent="flex-end">
          <StatusButton label="Copy" onPress={copy} />
        </box>
      }
    >
      <text fg={theme.text} wrapMode="word">
        {props.message}
      </text>
    </DialogDocument>
  )
}
