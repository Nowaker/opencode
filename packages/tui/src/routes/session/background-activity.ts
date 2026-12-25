import type { BackgroundItem, GlobalEvent, OpencodeClient } from "@opencode-ai/sdk/v2"
import { createSignal, onCleanup } from "solid-js"

export type BackgroundWake = NonNullable<BackgroundItem["wake"]>

/**
 * What runs in the background of the session in view, as the server lists it. The items' owners hold their state; an
 * event only says to list again, so nothing here can drift from what will really happen.
 */
export function createBackgroundActivity(input: {
  readonly client: () => OpencodeClient
  readonly on: (handler: (event: GlobalEvent) => void) => () => void
}) {
  const [items, setItems] = createSignal<readonly BackgroundItem[]>([])
  let watched: string | undefined
  let reading: Promise<void> | undefined
  // Something changed since the list being read was asked for.
  let stale = false

  const read = async () => {
    const sessionID = watched
    if (!sessionID) return
    const result = await input
      .client()
      .experimental.background.list({ sessionID })
      .catch(() => undefined)
    // An older engine has no such route, and may pass it to a page that answers something else.
    if (sessionID === watched && Array.isArray(result?.data)) setItems(result.data)
  }

  /** One list at a time: changes that come meanwhile share the one after it. Settles once the newest is in. */
  const refresh = () => {
    stale = true
    reading ??= (async () => {
      while (stale) {
        stale = false
        await read()
      }
      reading = undefined
    })()
    return reading
  }

  onCleanup(
    input.on((event) => {
      switch (event.payload.type) {
        case "session.background.changed":
        case "shell.background.started":
        case "shell.background.exited":
          if (event.payload.properties.sessionID === watched) void refresh()
          return
        case "message.updated": {
          const { sessionID, info } = event.payload.properties
          if (sessionID !== watched || info.role !== "assistant") return
          // A step that began after a result was stored may have read it, which only the server can tell.
          if (items().some((item) => item.resultMessageID !== undefined && item.resultMessageID < info.id)) void refresh()
          return
        }
        case "server.connected":
        case "server.instance.disposed":
          void refresh()
      }
    }),
  )

  return {
    items,
    /** Follows a session until the returned function is called or another one is followed. */
    watch: (sessionID: string) => {
      if (sessionID !== watched) {
        watched = sessionID
        setItems([])
        void refresh()
      }
      return () => {
        if (watched !== sessionID) return
        watched = undefined
        setItems([])
      }
    },
    /** Asks the item's owner to switch. `late`: its result was already handed over, or the item is gone. */
    setWake: async (sessionID: string, id: string, wake: BackgroundWake): Promise<{ late: boolean }> => {
      const result = await input.client().experimental.background.wake({ sessionID, itemID: id, wake })
      if (sessionID === watched) await refresh()
      if (result.data) return { late: result.data.late }
      if (result.response?.status === 404) return { late: true }
      throw new Error(refusal(result.error) ?? "Could not switch what this item's result does.")
    },
  }
}

function refusal(error: unknown) {
  if (typeof error === "object" && error !== null && "message" in error && typeof error.message === "string")
    return error.message
}

export type BackgroundActivity = ReturnType<typeof createBackgroundActivity>
