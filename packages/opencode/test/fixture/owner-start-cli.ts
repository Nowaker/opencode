import { ParkedChildRecovery } from "@/session/parked-child-recovery"

const owner = ParkedChildRecovery.localOwner()
const replaced = ParkedChildRecovery.ownerGone({ ...owner, owner: "a-replaced-owner", startedAt: Date.now() - 3_600_000 })
console.log(JSON.stringify({ owner, replaced }))
