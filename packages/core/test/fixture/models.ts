import path from "path"
import { ModelsDev } from "@opencode/core/models-dev"

// Core is env-free, so the default ModelsDev node refreshes from models.dev
// unless the graph says otherwise. Real-Location fixtures opt out here; the
// test harness refuses any request that slips past.
export const offlineModels = ModelsDev.node.replace(ModelsDev.configured({ fetch: false }))

// Building the bundled catalog takes seconds on a busy host. Fixtures that use none of its models can
// load this small one; boot-work.test.ts still covers a cold boot with the full catalog.
export const smallModels = ModelsDev.node.replace(
  ModelsDev.configured({ file: path.join(import.meta.dir, "../plugin/fixtures/models-dev.json"), fetch: false }),
)
