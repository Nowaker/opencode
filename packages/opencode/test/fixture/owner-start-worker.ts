import { ParkedChildRecovery } from "@/session/parked-child-recovery"

const port = globalThis as unknown as { postMessage(value: unknown): void }
port.postMessage(ParkedChildRecovery.localOwner().startedAt)
