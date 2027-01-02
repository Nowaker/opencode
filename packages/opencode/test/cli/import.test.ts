import { test, expect } from "bun:test"
import { formatImportFileError } from "../../src/cli/cmd/import"
import { Session } from "../../src/session/session"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { PlatformError } from "effect"

test("formats import file errors", () => {
  expect(
    formatImportFileError(
      "test.json",
      new PlatformError.PlatformError(
        new PlatformError.SystemError({
          _tag: "NotFound",
          module: "FileSystem",
          method: "readFileString",
        }),
      ),
    ),
  ).toBe("File not found: test.json")
  expect(
    formatImportFileError(
      "test.json",
      new PlatformError.PlatformError(
        new PlatformError.SystemError({
          _tag: "PermissionDenied",
          module: "FileSystem",
          method: "readFileString",
        }),
      ),
    ),
  ).toBe("Failed to read file: Permission denied")
  expect(
    formatImportFileError(
      "test.json",
      new FSUtil.FileSystemError({ method: "readJson", cause: new SyntaxError("Unexpected token") }),
    ),
  ).toBe("Invalid JSON in test.json: Unexpected token")
})

test("strips an imported transfer source hold without other routing journals", () => {
  expect(
    Session.withoutRoutingJournals({
      custom: { retained: true },
      vibeterm: {
        custom: "keep me",
        transferSourceHold: {
          sessionId: "ses_fixture",
          root: "ses_fixture",
          jobId: "fixture-job",
          machineId: "machine-A",
          target: "B",
          targetMachineId: "machine-B",
        },
      },
    }),
  ).toEqual({ custom: { retained: true }, vibeterm: { custom: "keep me" } })
})
