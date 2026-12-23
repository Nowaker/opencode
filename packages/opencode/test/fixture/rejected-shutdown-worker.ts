import { rejects, strictEqual } from "node:assert"
import { Watcher } from "@opencode-ai/core/filesystem/watcher"
import { OwnerQuiescence } from "../../src/owner/quiescence"
import { InstanceRuntime } from "../../src/project/instance-runtime"

onmessage = async (event: MessageEvent<string>) => {
  const { rpc } = await import("../../src/cli/tui/worker")
  await InstanceRuntime.load({ directory: event.data })
  const state = { ended: false }
  Watcher.watchers.open(Promise.resolve({
    unsubscribe: async () => {
      // Goes the way of the shutdown's own disposal and starts behind it, so that one has been refused by now.
      await rejects(InstanceRuntime.disposeAllInstances("exit"), OwnerQuiescence.Sealed)
      await new Promise((resolve) => setImmediate(resolve))
      state.ended = true
    },
  }))
  // As while Vibeterm parks an idle tab: the owner is sealed, but not retired yet.
  using _ = OwnerQuiescence.lease()
  await rejects(rpc.shutdown(), OwnerQuiescence.Sealed)
  strictEqual(state.ended, true)
  postMessage("waited")
}
