import { isClick, onClick } from "../../ui/click"

export function onHeaderClick<E extends Parameters<typeof isClick>[0] & { modifiers: { ctrl: boolean } }>(
  run: (event: E) => void,
) {
  let plain = false
  const click = onClick((event: E) => {
    if (plain) run(event)
  })
  return {
    onMouseDown(event: E) {
      plain = !event.modifiers.ctrl
      click.onMouseDown(event)
    },
    onMouseUp: click.onMouseUp,
  }
}
