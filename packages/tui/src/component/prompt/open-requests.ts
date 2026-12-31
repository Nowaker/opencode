import { createSignal } from "solid-js"
import { timers, type Timers } from "./left-running"

type Sent = { readonly sessionID: string; readonly name: string; readonly answered?: true }

/** How long a turn may take to show once its request was answered. It is there within a fraction of a second. */
const SHOWS_MS = 3_000

/*
 * The requests of this terminal whose work an idle session does not show yet, or no longer: a turn takes up to seconds
 * to show, and an answer comes behind the end. A Stop names them, and the engine ends those and nothing else, also one
 * that the Stop has overtaken.
 */
export function createOpenRequests({ after }: Pick<Timers, "after"> = timers) {
  const [open, setOpen] = createSignal<readonly Sent[]>([])
  const close = (done: (sent: Sent) => boolean) => {
    if (open().some(done)) setOpen((all) => all.filter((sent) => !done(sent)))
  }
  return {
    of: (sessionID: string | undefined) => open().filter((sent) => sent.sessionID === sessionID).map(({ name }) => name),
    /** The session shows as running. What was answered is part of that, and a Stop needs no name for it any more. */
    shown: (sessionID: string) => close((sent) => sent.sessionID === sessionID && sent.answered === true),
    /** `began` tells from the answer whether a turn is under way that may not show yet. */
    send<Answer>(
      sessionID: string,
      request: (headers: Record<string, string>) => Promise<Answer>,
      began: (answer: Answer) => boolean = () => false,
    ) {
      const sent: Sent = { sessionID, name: crypto.randomUUID() }
      setOpen((all) => [...all, sent])
      const over = () => close(({ name }) => name === sent.name)
      const answer = request({ "x-opencode-request-id": sent.name })
      void answer.then((answer) => {
        if (!began(answer)) return over()
        setOpen((all) => all.map((other) => (other.name === sent.name ? { ...other, answered: true } : other)))
        after(SHOWS_MS, over)
      }, over)
      return answer
    },
  }
}
