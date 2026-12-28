import { existsSync, readFileSync } from "node:fs"
import { ParkedChildRecovery } from "@/session/parked-child-recovery"

// What counting-ps has logged so far: the elapsed-time lookups of this process.
const calls = () => {
  const log = process.env.PS_CALLS
  return log && existsSync(log) ? readFileSync(log, "utf8").split("\n").filter((line) => line === `-o etime= -p ${process.pid}`).length : 0
}
const loaded = calls()
const owner = ParkedChildRecovery.localOwner()
const replaced = ParkedChildRecovery.ownerGone({ ...owner, owner: "a-replaced-owner", startedAt: Date.now() - 3_600_000,
  ...(owner.boot && { boot: { ...owner.boot, startTicks: owner.boot.startTicks - 1 } }) })
console.log(JSON.stringify({ owner, replaced, again: ParkedChildRecovery.localOwner(), lookups: { loaded, used: calls() } }))
