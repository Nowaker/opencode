import { Question } from "@/question"
import { QuestionID } from "@/question/schema"
import { ExactOwnerFence } from "@/session/exact-owner-fence"
import { SessionID } from "@/session/schema"
import { Schema } from "effect"
import { HttpApi, HttpApiEndpoint, HttpApiError, HttpApiGroup, OpenApi } from "effect/unstable/httpapi"
import { QuestionNotFoundError } from "../errors"
import { Authorization } from "../middleware/authorization"
import { InstanceContextMiddleware } from "../middleware/instance-context"
import { WorkspaceRoutingMiddleware, WorkspaceRoutingQuery } from "../middleware/workspace-routing"
import { described } from "./metadata"

const root = "/question"
const ReplyPayload = Schema.Struct({
  answers: Schema.Array(Question.Answer).annotate({
    description: "User answers in order of questions (each answer is an array of selected labels)",
  }),
})

const ExactVersion = Schema.Literal(1)
const maxExactIDLength = 512
const exactIdentity = {
  version: ExactVersion,
  sessionID: SessionID.check(Schema.isMaxLength(maxExactIDLength)),
  expectedCallID: Schema.NonEmptyString.check(Schema.isMaxLength(maxExactIDLength)),
  fence: ExactOwnerFence.check(
    Schema.makeFilter((value) =>
      value.machineId.length > maxExactIDLength ||
      (value.authority.kind === "transfer" && value.authority.jobId.length > maxExactIDLength)
        ? "Exact owner fence identifiers must not exceed 512 characters"
        : undefined,
    ),
  ),
}
const ExactAnswers = Schema.Array(
  Schema.Array(Schema.String.check(Schema.isMaxLength(8192))).check(Schema.isMaxLength(32)),
).check(Schema.isMaxLength(32))

export const ExactSettlePayload = Schema.Union([
  Schema.Struct({ ...exactIdentity, action: Schema.Literal("reply"), answers: ExactAnswers }),
  Schema.Struct({ ...exactIdentity, action: Schema.Literal("reject") }),
])

const ExactSettleResult = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("accepted") }),
  Schema.Struct({
    kind: Schema.Literal("refused"),
    code: Schema.Literals(["stale", "wrong-home", "expired", "unverified"]),
  }),
])

export const QuestionApi = HttpApi.make("question")
  .add(
    HttpApiGroup.make("question")
      .add(
        HttpApiEndpoint.get("list", root, {
          query: WorkspaceRoutingQuery,
          success: described(Schema.Array(Question.Request), "List of pending questions"),
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "question.list",
            summary: "List pending questions",
            description: "Get all pending question requests across all sessions.",
          }),
        ),
        HttpApiEndpoint.post("reply", `${root}/:requestID/reply`, {
          params: { requestID: QuestionID },
          query: WorkspaceRoutingQuery,
          payload: ReplyPayload,
          success: described(Schema.Boolean, "Question answered successfully"),
          error: [HttpApiError.BadRequest, QuestionNotFoundError],
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "question.reply",
            summary: "Reply to question request",
            description: "Provide answers to a question request from the AI assistant.",
          }),
        ),
        HttpApiEndpoint.post("reject", `${root}/:requestID/reject`, {
          params: { requestID: QuestionID },
          query: WorkspaceRoutingQuery,
          success: described(Schema.Boolean, "Question rejected successfully"),
          error: [HttpApiError.BadRequest, QuestionNotFoundError],
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "question.reject",
            summary: "Reject question request",
            description: "Reject a question request from the AI assistant.",
          }),
        ),
        HttpApiEndpoint.post("settleExact", `${root}/:requestID/settle-exact`, {
          params: { requestID: QuestionID.check(Schema.isMaxLength(maxExactIDLength)) },
          query: WorkspaceRoutingQuery,
          payload: ExactSettlePayload,
          success: described(ExactSettleResult, "Exact question settlement decision"),
          error: HttpApiError.BadRequest,
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "question.settleExact",
            summary: "Settle an exact pending question",
            description: "Reply or reject only when the pending session, tool call, and owner fence match.",
          }),
        ),
      )
      .annotateMerge(
        OpenApi.annotations({
          title: "question",
          description: "Question routes.",
        }),
      )
      .middleware(InstanceContextMiddleware)
      .middleware(WorkspaceRoutingMiddleware)
      .add(
        HttpApiEndpoint.get("exactControl", `${root}/exact-control`, {
          query: WorkspaceRoutingQuery,
          success: described(Schema.Struct({ version: ExactVersion }), "Exact question control capability"),
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "question.exactControl",
            summary: "Get exact question control capability",
            description: "Report this process's exact question settlement protocol without loading an instance.",
          }),
        ),
      )
      .middleware(Authorization),
  )
  .annotateMerge(
    OpenApi.annotations({
      title: "opencode HttpApi",
      version: "0.0.1",
      description: "Effect HttpApi surface for instance routes.",
    }),
  )
