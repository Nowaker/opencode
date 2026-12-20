import { searchRecords } from "./find-matcher"
import type { FindWorkerRequest } from "./find-search"

self.onmessage = (event: MessageEvent<FindWorkerRequest>) => {
  self.postMessage(searchRecords(...event.data))
}
