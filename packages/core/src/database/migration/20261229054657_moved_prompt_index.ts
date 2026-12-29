import { Effect } from "effect"
import type { DatabaseMigration } from "../migration"

export default {
  id: "20261229054657_moved_prompt_index",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(
        `CREATE INDEX \`message_moved_prompt_session_idx\` ON \`message\` (\`session_id\`) WHERE json_type("message"."data", '$.movedFrom') = 'array';`,
      )
    })
  },
} satisfies DatabaseMigration.Migration
