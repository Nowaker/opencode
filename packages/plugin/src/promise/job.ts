import type { OpenCodeClient } from "@opencode/client"
import type { Job } from "@opencode/schema/job"

export interface JobDomain {
  readonly list: (input: {
    readonly parentSessionID: string
    readonly descendants?: boolean
  }) => Promise<{ readonly data: ReadonlyArray<typeof Job.Info.Encoded> }>
  readonly cancel: OpenCodeClient["experimental"]["job"]["cancelOwned"]
  /** Reads an owned native outcome; aborting wait stops only the reader. */
  readonly result: (
    input: { readonly parentID: string; readonly jobID: string; readonly wait?: boolean },
    options?: { readonly signal?: AbortSignal },
  ) => Promise<typeof Job.Result.Encoded>
}
