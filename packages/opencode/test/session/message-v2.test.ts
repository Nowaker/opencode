import { describe, expect, test } from "bun:test"
import { SessionV1 } from "@opencode-ai/core/v1/session"
import { createXai } from "@ai-sdk/xai"
import { Effect } from "effect"
import { APICallError, generateText, type ModelMessage } from "ai"
import { owedContinuation } from "../../src/session/compaction-continuation"
import { MessageV2 } from "../../src/session/message-v2"
import { ProviderTransform } from "@/provider/transform"
import type { Provider } from "@/provider/provider"

import { SessionID, MessageID, PartID } from "../../src/session/schema"
import { Question } from "../../src/question"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { ModelV2 } from "@opencode-ai/core/model"

const sessionID = SessionID.make("session")
const providerID = ProviderV2.ID.make("test")
const model: Provider.Model = {
  id: ModelV2.ID.make("test-model"),
  providerID,
  api: {
    id: "test-model",
    url: "https://example.com",
    npm: "@ai-sdk/openai",
  },
  name: "Test Model",
  capabilities: {
    temperature: true,
    reasoning: false,
    attachment: false,
    toolcall: true,
    input: {
      text: true,
      audio: false,
      image: false,
      video: false,
      pdf: false,
    },
    output: {
      text: true,
      audio: false,
      image: false,
      video: false,
      pdf: false,
    },
    interleaved: false,
  },
  cost: {
    input: 0,
    output: 0,
    cache: {
      read: 0,
      write: 0,
    },
  },
  limit: {
    context: 0,
    input: 0,
    output: 0,
  },
  status: "active",
  options: {},
  headers: {},
  release_date: "2026-01-01",
}

function userInfo(id: string): SessionV1.User {
  return {
    id,
    sessionID,
    role: "user",
    time: { created: 0 },
    agent: "user",
    model: { providerID, modelID: ModelV2.ID.make("test") },
    tools: {},
    mode: "",
  } as unknown as SessionV1.User
}

function assistantInfo(
  id: string,
  parentID: string,
  error?: SessionV1.Assistant["error"],
  meta?: { providerID: string; modelID: string },
): SessionV1.Assistant {
  const infoModel = meta ?? { providerID: model.providerID, modelID: model.api.id }
  return {
    id,
    sessionID,
    role: "assistant",
    time: { created: 0 },
    error,
    parentID,
    modelID: infoModel.modelID,
    providerID: infoModel.providerID,
    mode: "",
    agent: "agent",
    path: { cwd: "/", root: "/" },
    cost: 0,
    tokens: {
      input: 0,
      output: 0,
      reasoning: 0,
      cache: { read: 0, write: 0 },
    },
  } as unknown as SessionV1.Assistant
}

function basePart(messageID: string, id: string) {
  return {
    id: PartID.make(id.startsWith("prt") ? id : `prt_${id}`),
    sessionID,
    messageID: MessageID.make(messageID.startsWith("msg") ? messageID : `msg_${messageID}`),
  }
}

describe("session.message-v2.toModelMessage", () => {
  test("filters out messages with no parts", async () => {
    const input: SessionV1.WithParts[] = [
      {
        info: userInfo("m-empty"),
        parts: [],
      },
      {
        info: userInfo("m-user"),
        parts: [
          {
            ...basePart("m-user", "p1"),
            type: "text",
            text: "hello",
          },
        ] as SessionV1.Part[],
      },
    ]

    expect(await MessageV2.toModelMessages(input, model)).toStrictEqual([
      {
        role: "user",
        content: [{ type: "text", text: "hello" }],
      },
    ])
  })

  test("the machine stamp the TUI footer shows never reaches the model", async () => {
    const conversation = (stamp: (id: string) => object): SessionV1.WithParts[] => [
      {
        info: { ...userInfo("m-user"), ...stamp("m-user") } as SessionV1.User,
        parts: [{ ...basePart("m-user", "u1"), type: "text", text: "run tool" }] as SessionV1.Part[],
      },
      {
        info: { ...assistantInfo("m-assistant", "m-user"), ...stamp("m-assistant") } as SessionV1.Assistant,
        parts: [
          { ...basePart("m-assistant", "a1"), type: "text", text: "done" },
          {
            ...basePart("m-assistant", "a2"),
            type: "tool",
            callID: "call-1",
            tool: "bash",
            state: {
              status: "completed",
              input: { cmd: "ls" },
              output: "ok",
              title: "Bash",
              metadata: {},
              time: { start: 0, end: 1 },
            },
          },
        ] as SessionV1.Part[],
      },
    ]
    const stamped = (id: string) => ({
      vibeterm: {
        creator: {
          machineId: "8b1f2c3d-machine-id",
          machine: "stamped-machine",
          hostname: "stamped-host.local",
          platform: "darwin",
          objectId: id,
          at: 1,
          source: "stamped",
        },
      },
    })
    const bytes = async (input: SessionV1.WithParts[]) =>
      JSON.stringify(ProviderTransform.message(await MessageV2.toModelMessages(input, model), model, {}))
    const plain = await bytes(conversation(() => ({})))
    const withStamp = await bytes(conversation(stamped))
    expect(withStamp).toBe(plain)
    for (const value of ["stamped-machine", "stamped-host", "8b1f2c3d", "vibeterm"]) expect(withStamp).not.toContain(value)
  })

  test("filters out messages with only ignored parts", async () => {
    const messageID = "m-user"

    const input: SessionV1.WithParts[] = [
      {
        info: userInfo(messageID),
        parts: [
          {
            ...basePart(messageID, "p1"),
            type: "text",
            text: "ignored",
            ignored: true,
          },
        ] as SessionV1.Part[],
      },
    ]

    expect(await MessageV2.toModelMessages(input, model)).toStrictEqual([])
  })

  test("filters out user messages with only empty text parts", async () => {
    const messageID = "m-user"

    const input: SessionV1.WithParts[] = [
      {
        info: userInfo(messageID),
        parts: [
          {
            ...basePart(messageID, "p1"),
            type: "text",
            text: "",
          },
        ] as SessionV1.Part[],
      },
    ]

    expect(await MessageV2.toModelMessages(input, model)).toStrictEqual([])
  })

  test("filters empty user text parts while keeping non-empty parts", async () => {
    const messageID = "m-user"

    const input: SessionV1.WithParts[] = [
      {
        info: userInfo(messageID),
        parts: [
          {
            ...basePart(messageID, "p1"),
            type: "text",
            text: "",
          },
          {
            ...basePart(messageID, "p2"),
            type: "text",
            text: "hello",
          },
        ] as SessionV1.Part[],
      },
    ]

    expect(await MessageV2.toModelMessages(input, model)).toStrictEqual([
      {
        role: "user",
        content: [{ type: "text", text: "hello" }],
      },
    ])
  })

  test("includes synthetic text parts", async () => {
    const messageID = "m-user"

    const input: SessionV1.WithParts[] = [
      {
        info: userInfo(messageID),
        parts: [
          {
            ...basePart(messageID, "p1"),
            type: "text",
            text: "hello",
            synthetic: true,
          },
        ] as SessionV1.Part[],
      },
      {
        info: assistantInfo("m-assistant", messageID),
        parts: [
          {
            ...basePart("m-assistant", "a1"),
            type: "text",
            text: "assistant",
            synthetic: true,
          },
        ] as SessionV1.Part[],
      },
    ]

    expect(await MessageV2.toModelMessages(input, model)).toStrictEqual([
      {
        role: "user",
        content: [{ type: "text", text: "hello" }],
      },
      {
        role: "assistant",
        content: [{ type: "text", text: "assistant" }],
      },
    ])
  })

  test("never sends user text part metadata, such as Vibeterm delivery provenance, to the model", async () => {
    const messageID = "m-user"
    const compact = "[vibeterm_metadata]\ncall: vibeterm_prompt_session\n[/vibeterm_metadata]\n\nbody"
    const secret = "full-provenance-only-for-the-reader"
    const input: SessionV1.WithParts[] = [
      {
        info: userInfo(messageID),
        parts: [
          {
            ...basePart(messageID, "p1"),
            type: "text",
            text: compact,
            metadata: {
              vibeterm: {
                schema: 1,
                provenance: {
                  block: `[vibeterm_metadata]\ncall: vibeterm_prompt_session\nnote: ${secret}\n[/vibeterm_metadata]`,
                  entries: [{ key: "note", value: { kind: "scalar", value: secret } }],
                  displayText: `${secret}\nbody`,
                },
              },
            },
          },
        ] as SessionV1.Part[],
      },
    ]

    const messages = await MessageV2.toModelMessages(input, model)
    expect(messages).toStrictEqual([{ role: "user", content: [{ type: "text", text: compact }] }])
    expect(JSON.stringify(messages)).not.toContain(secret)
  })

  test("converts user text/file parts and injects compaction/subtask prompts", async () => {
    const messageID = "m-user"

    const input: SessionV1.WithParts[] = [
      {
        info: userInfo(messageID),
        parts: [
          {
            ...basePart(messageID, "p1"),
            type: "text",
            text: "hello",
          },
          {
            ...basePart(messageID, "p2"),
            type: "text",
            text: "ignored",
            ignored: true,
          },
          {
            ...basePart(messageID, "p3"),
            type: "file",
            mime: "image/png",
            filename: "img.png",
            url: "https://example.com/img.png",
          },
          {
            ...basePart(messageID, "p4"),
            type: "file",
            mime: "text/plain",
            filename: "note.txt",
            url: "https://example.com/note.txt",
          },
          {
            ...basePart(messageID, "p5"),
            type: "file",
            mime: "application/x-directory",
            filename: "dir",
            url: "https://example.com/dir",
          },
          {
            ...basePart(messageID, "p6"),
            type: "compaction",
            auto: true,
          },
          {
            ...basePart(messageID, "p7"),
            type: "subtask",
            prompt: "prompt",
            description: "desc",
            agent: "agent",
          },
        ] as SessionV1.Part[],
      },
      // The compaction's request is shown only with its summary.
      {
        info: { ...assistantInfo("m-summary", messageID), summary: true, finish: "stop" } as SessionV1.Assistant,
        parts: [{ ...basePart("m-summary", "s1"), type: "text", text: "the summary" }] as SessionV1.Part[],
      },
    ]

    expect((await MessageV2.toModelMessages(input, model)).slice(0, 1)).toStrictEqual([
      {
        role: "user",
        content: [
          { type: "text", text: "hello" },
          {
            type: "file",
            mediaType: "image/png",
            filename: "img.png",
            data: "https://example.com/img.png",
          },
          { type: "text", text: "What did we do so far?" },
          { type: "text", text: "The following tool was executed by the user" },
        ],
      },
    ])
  })

  test("replays a textual or unsupported attachment from older history as text, never as a file", async () => {
    const messageID = "m-user"
    const markdown = "# Notes\n\nbody"
    const input: SessionV1.WithParts[] = [
      {
        info: userInfo(messageID),
        parts: [
          {
            ...basePart(messageID, "p1"),
            type: "file",
            mime: "text/markdown",
            filename: "notes.md",
            url: `data:text/markdown;base64,${Buffer.from(markdown).toString("base64")}`,
          },
          {
            ...basePart(messageID, "p2"),
            type: "file",
            mime: "application/zip",
            filename: "bundle.zip",
            url: "data:application/zip;base64,UEsDBA==",
          },
        ] as SessionV1.Part[],
      },
    ]

    expect(await MessageV2.toModelMessages(input, model)).toStrictEqual([
      {
        role: "user",
        content: [
          { type: "text", text: 'Called the Read tool with the following input: {"filePath":"notes.md"}' },
          { type: "text", text: markdown },
          { type: "text", text: "[Attached application/zip: bundle.zip]" },
        ],
      },
    ])
  })

  test("converts assistant tool completion into tool-call + tool-result messages with attachments", async () => {
    const userID = "m-user"
    const assistantID = "m-assistant"

    const input: SessionV1.WithParts[] = [
      {
        info: userInfo(userID),
        parts: [
          {
            ...basePart(userID, "u1"),
            type: "text",
            text: "run tool",
          },
        ] as SessionV1.Part[],
      },
      {
        info: assistantInfo(assistantID, userID),
        parts: [
          {
            ...basePart(assistantID, "a1"),
            type: "text",
            text: "done",
            metadata: { openai: { assistant: "meta" } },
          },
          {
            ...basePart(assistantID, "a2"),
            type: "tool",
            callID: "call-1",
            tool: "bash",
            state: {
              status: "completed",
              input: { cmd: "ls" },
              output: "ok",
              title: "Bash",
              metadata: {},
              time: { start: 0, end: 1 },
              attachments: [
                {
                  ...basePart(assistantID, "file-1"),
                  type: "file",
                  mime: "image/png",
                  filename: "attachment.png",
                  url: "data:image/png;base64,Zm9v",
                },
                {
                  ...basePart(assistantID, "file-2"),
                  type: "file",
                  mime: "image/heif",
                  filename: "attachment.heif",
                  url: "data:image/heif;base64,Zm9v",
                },
              ],
            },
            metadata: { openai: { tool: "meta" } },
          },
        ] as SessionV1.Part[],
      },
    ]

    expect(await MessageV2.toModelMessages(input, model)).toStrictEqual([
      {
        role: "user",
        content: [{ type: "text", text: "run tool" }],
      },
      {
        role: "assistant",
        content: [
          { type: "text", text: "done", providerOptions: { openai: { assistant: "meta" } } },
          {
            type: "tool-call",
            toolCallId: "call-1",
            toolName: "bash",
            input: { cmd: "ls" },
            providerExecuted: undefined,
            providerOptions: { openai: { tool: "meta" } },
          },
        ],
      },
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "call-1",
            toolName: "bash",
            output: {
              type: "content",
              value: [
                { type: "text", text: expect.stringMatching(/^ok\b.*attachment\.heif/s) },
                { type: "media", mediaType: "image/png", data: "Zm9v" },
              ],
            },
            providerOptions: { openai: { tool: "meta" } },
          },
        ],
      },
    ])
  })

  test("preserves jpeg tool-result media for anthropic models", async () => {
    const anthropicModel: Provider.Model = {
      ...model,
      id: ModelV2.ID.make("anthropic/claude-opus-4-7"),
      providerID: ProviderV2.ID.make("anthropic"),
      api: {
        id: "claude-opus-4-7-20250805",
        url: "https://api.anthropic.com",
        npm: "@ai-sdk/anthropic",
      },
      capabilities: {
        ...model.capabilities,
        attachment: true,
        input: {
          ...model.capabilities.input,
          image: true,
          pdf: true,
        },
      },
    }
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]).toString(
      "base64",
    )
    const userID = "m-user-anthropic"
    const assistantID = "m-assistant-anthropic"
    const input: SessionV1.WithParts[] = [
      {
        info: userInfo(userID),
        parts: [
          {
            ...basePart(userID, "u1-anthropic"),
            type: "text",
            text: "run tool",
          },
        ] as SessionV1.Part[],
      },
      {
        info: assistantInfo(assistantID, userID),
        parts: [
          {
            ...basePart(assistantID, "a1-anthropic"),
            type: "tool",
            callID: "call-anthropic-1",
            tool: "read",
            state: {
              status: "completed",
              input: { filePath: "/tmp/rails-demo.png" },
              output: "Image read successfully",
              title: "Read",
              metadata: {},
              time: { start: 0, end: 1 },
              attachments: [
                {
                  ...basePart(assistantID, "file-anthropic-1"),
                  type: "file",
                  mime: "image/jpeg",
                  filename: "rails-demo.png",
                  url: `data:image/jpeg;base64,${jpeg}`,
                },
              ],
            },
          },
        ] as SessionV1.Part[],
      },
    ]

    const result = ProviderTransform.message(await MessageV2.toModelMessages(input, anthropicModel), anthropicModel, {})
    expect(result).toHaveLength(3)
    expect(result[2].role).toBe("tool")
    expect(result[2].content[0]).toMatchObject({
      type: "tool-result",
      toolCallId: "call-anthropic-1",
      toolName: "read",
      output: {
        type: "content",
        value: [
          { type: "text", text: "Image read successfully" },
          { type: "media", mediaType: "image/jpeg", data: jpeg },
        ],
      },
    })
  })

  test("sends tool-result images to xai responses as input_image", async () => {
    const xaiModel: Provider.Model = {
      ...model,
      id: ModelV2.ID.make("grok-4.7"),
      providerID: ProviderV2.ID.make("xai"),
      api: {
        id: "grok-4.7",
        url: "https://api.x.ai/v1",
        npm: "@ai-sdk/xai",
      },
      capabilities: {
        ...model.capabilities,
        attachment: true,
        input: {
          ...model.capabilities.input,
          image: true,
        },
      },
    }
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).toString("base64")
    const userID = "m-user-xai"
    const assistantID = "m-assistant-xai"
    const input: SessionV1.WithParts[] = [
      {
        info: userInfo(userID),
        parts: [
          {
            ...basePart(userID, "u1-xai"),
            type: "text",
            text: "describe the diagram",
          },
        ] as SessionV1.Part[],
      },
      {
        info: assistantInfo(assistantID, userID),
        parts: [
          {
            ...basePart(assistantID, "a1-xai"),
            type: "tool",
            callID: "call-xai-1",
            tool: "read",
            state: {
              status: "completed",
              input: { filePath: "/tmp/diagram.png" },
              output: "Image read successfully",
              title: "Read",
              metadata: {},
              time: { start: 0, end: 1 },
              attachments: [
                {
                  ...basePart(assistantID, "file-xai-1"),
                  type: "file",
                  mime: "image/png",
                  filename: "diagram.png",
                  url: `data:image/png;base64,${png}`,
                },
              ],
            },
          },
        ] as SessionV1.Part[],
      },
    ]

    const bodies: Record<string, unknown>[] = []
    const xai = createXai({
      apiKey: "test",
      fetch: Object.assign(
        async (url: RequestInfo | URL, init?: RequestInit) => {
          bodies.push(await new Request(url, init).json())
          return new Response("{}", { status: 400 })
        },
        { preconnect: globalThis.fetch.preconnect },
      ),
    })
    await generateText({
      model: xai.responses(xaiModel.api.id),
      messages: ProviderTransform.message(await MessageV2.toModelMessages(input, xaiModel), xaiModel, {}),
      providerOptions: { xai: { promptCacheKey: "session", reasoningEffort: "xhigh" } },
      maxRetries: 0,
    }).catch(() => undefined)

    expect(bodies).toHaveLength(1)
    expect(bodies[0].prompt_cache_key).toBe("session")
    expect(bodies[0].reasoning).toEqual({ effort: "xhigh" })
    expect(bodies[0].input).toContainEqual({
      type: "function_call_output",
      call_id: "call-xai-1",
      output: [
        { type: "input_text", text: "Image read successfully" },
        { type: "input_image", image_url: `data:image/png;base64,${png}` },
      ],
    })
  })

  test("drops tool-result images xai rejects but keeps png and webp", async () => {
    const xaiModel: Provider.Model = {
      ...model,
      id: ModelV2.ID.make("grok-4.7"),
      providerID: ProviderV2.ID.make("xai"),
      api: {
        id: "grok-4.7",
        url: "https://api.x.ai/v1",
        npm: "@ai-sdk/xai",
      },
      capabilities: {
        ...model.capabilities,
        attachment: true,
        input: {
          ...model.capabilities.input,
          image: true,
        },
      },
    }
    const images = [
      { mime: "image/png", data: Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString("base64") },
      { mime: "image/gif", data: Buffer.from("GIF89a").toString("base64") },
      { mime: "image/webp", data: Buffer.from("RIFFWEBP").toString("base64") },
    ]
    const userID = "m-user-xai-gif"
    const assistantID = "m-assistant-xai-gif"
    const input: SessionV1.WithParts[] = [
      {
        info: userInfo(userID),
        parts: [
          {
            ...basePart(userID, "u1-xai-gif"),
            type: "text",
            text: "describe the images",
          },
        ] as SessionV1.Part[],
      },
      {
        info: assistantInfo(assistantID, userID),
        parts: [
          {
            ...basePart(assistantID, "a1-xai-gif"),
            type: "tool",
            callID: "call-xai-gif",
            tool: "read",
            state: {
              status: "completed",
              input: { filePath: "/tmp/images" },
              output: "Images read successfully",
              title: "Read",
              metadata: {},
              time: { start: 0, end: 1 },
              attachments: images.map((image, index) => ({
                ...basePart(assistantID, `file-xai-gif-${index}`),
                type: "file" as const,
                mime: image.mime,
                filename: `image-${index}`,
                url: `data:${image.mime};base64,${image.data}`,
              })),
            },
          },
        ] as SessionV1.Part[],
      },
    ]

    const bodies: Record<string, unknown>[] = []
    const xai = createXai({
      apiKey: "test",
      fetch: Object.assign(
        async (url: RequestInfo | URL, init?: RequestInit) => {
          bodies.push(await new Request(url, init).json())
          return new Response("{}", { status: 400 })
        },
        { preconnect: globalThis.fetch.preconnect },
      ),
    })
    await generateText({
      model: xai.responses(xaiModel.api.id),
      messages: ProviderTransform.message(await MessageV2.toModelMessages(input, xaiModel), xaiModel, {}),
      maxRetries: 0,
    }).catch(() => undefined)

    expect(bodies).toHaveLength(1)
    expect(bodies[0].input).toContainEqual({
      type: "function_call_output",
      call_id: "call-xai-gif",
      output: [
        { type: "input_text", text: "Images read successfully" },
        { type: "input_image", image_url: `data:image/png;base64,${images[0].data}` },
        { type: "input_image", image_url: `data:image/webp;base64,${images[2].data}` },
      ],
    })
    expect(JSON.stringify(bodies[0])).not.toContain("image/gif")
  })

  test("moves bedrock pdf tool-result media into a separate user message", async () => {
    const bedrockModel: Provider.Model = {
      ...model,
      id: ModelV2.ID.make("amazon-bedrock/anthropic.claude-sonnet-4-6"),
      providerID: ProviderV2.ID.make("amazon-bedrock"),
      api: {
        id: "anthropic.claude-sonnet-4-6",
        url: "https://bedrock-runtime.us-east-1.amazonaws.com",
        npm: "@ai-sdk/amazon-bedrock",
      },
      capabilities: {
        ...model.capabilities,
        attachment: true,
        input: {
          ...model.capabilities.input,
          image: true,
          pdf: true,
        },
      },
    }
    const pdf = Buffer.from("%PDF-1.4\n").toString("base64")
    const userID = "m-user-bedrock-pdf"
    const assistantID = "m-assistant-bedrock-pdf"
    const input: SessionV1.WithParts[] = [
      {
        info: userInfo(userID),
        parts: [
          {
            ...basePart(userID, "u1-bedrock-pdf"),
            type: "text",
            text: "run tool",
          },
        ] as SessionV1.Part[],
      },
      {
        info: assistantInfo(assistantID, userID),
        parts: [
          {
            ...basePart(assistantID, "a1-bedrock-pdf"),
            type: "tool",
            callID: "call-bedrock-pdf-1",
            tool: "read",
            state: {
              status: "completed",
              input: { filePath: "/tmp/example.pdf" },
              output: "PDF read successfully",
              title: "Read",
              metadata: {},
              time: { start: 0, end: 1 },
              attachments: [
                {
                  ...basePart(assistantID, "file-bedrock-pdf-1"),
                  type: "file",
                  mime: "application/pdf",
                  filename: "example.pdf",
                  url: `data:application/pdf;base64,${pdf}`,
                },
              ],
            },
          },
        ] as SessionV1.Part[],
      },
    ]

    expect(await MessageV2.toModelMessages(input, bedrockModel)).toStrictEqual([
      {
        role: "user",
        content: [{ type: "text", text: "run tool" }],
      },
      {
        role: "assistant",
        content: [
          {
            type: "tool-call",
            toolCallId: "call-bedrock-pdf-1",
            toolName: "read",
            input: { filePath: "/tmp/example.pdf" },
            providerExecuted: undefined,
          },
        ],
      },
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "call-bedrock-pdf-1",
            toolName: "read",
            output: { type: "text", value: "PDF read successfully" },
          },
        ],
      },
      {
        role: "user",
        content: [
          { type: "text", text: "Attached media from tool result:" },
          {
            type: "file",
            mediaType: "application/pdf",
            filename: "example.pdf",
            data: `data:application/pdf;base64,${pdf}`,
          },
        ],
      },
    ])
  })

  const replayed = (from: { providerID: string; modelID: string }, to: { providerID: string; modelID: string }) => {
    const npm = to.providerID.startsWith("openai") ? "@ai-sdk/openai" : "@ai-sdk/anthropic"
    const key = npm === "@ai-sdk/openai" ? "openai" : "anthropic"
    const target: Provider.Model = {
      ...model,
      id: ModelV2.ID.make(to.modelID),
      providerID: ProviderV2.ID.make(to.providerID),
      api: { id: to.modelID, url: "http://meridian-proxy.localhost:3450/v1", npm },
      capabilities: { ...model.capabilities, reasoning: true },
    }
    const input: SessionV1.WithParts[] = [
      { info: userInfo("m-user"), parts: [{ ...basePart("m-user", "u1"), type: "text", text: "run tool" }] as SessionV1.Part[] },
      {
        info: assistantInfo("m-assistant", "m-user", undefined, from),
        parts: [
          { ...basePart("m-assistant", "a1"), type: "reasoning", text: "thinking", metadata: { [key]: { signature: "sig" } }, time: { start: 0 } },
          { ...basePart("m-assistant", "a2"), type: "text", text: "done", metadata: { [key]: { itemId: "item" } } },
          {
            ...basePart("m-assistant", "a3"),
            type: "tool",
            callID: "call-1",
            tool: "bash",
            state: { status: "completed", input: { cmd: "ls" }, output: "ok", title: "Bash", metadata: {}, time: { start: 0, end: 1 } },
            metadata: { [key]: { itemId: "tool" } },
          },
        ] as SessionV1.Part[],
      },
    ]
    return MessageV2.toModelMessages(input, target)
  }

  test.each([
    ["anthropic", "claude-opus-5-6", ["anthropic-prioritized", "anthropic-unrestricted", "anthropic-cybersec", "anthropic-restricted"]],
    ["openai", "gpt-6.2-sol", ["openai-prioritized", "openai-unrestricted"]],
  ])("replays the history unchanged when a session moves between %s and its Meridian account pools", async (base, modelID, pools) => {
    const plain = { providerID: base, modelID }
    const unmoved = await replayed(plain, plain)
    expect(JSON.stringify(unmoved)).toContain('"type":"reasoning"')
    for (const providerID of pools) {
      expect(await replayed(plain, { providerID, modelID })).toStrictEqual(unmoved)
      expect(await replayed({ providerID, modelID }, plain)).toStrictEqual(unmoved)
      expect(await replayed({ providerID, modelID }, { providerID: pools[0], modelID })).toStrictEqual(unmoved)
    }
  })

  test.each([
    ["another model of the same pool", { providerID: "anthropic", modelID: "claude-opus-5-5" }],
    ["a provider with its own upstream", { providerID: "anthropic2", modelID: "claude-opus-5-6" }],
    ["the other family", { providerID: "openai-unrestricted", modelID: "claude-opus-5-6" }],
  ])("does not replay reasoning from %s", async (_, from) => {
    const result = await replayed(from, { providerID: "anthropic-unrestricted", modelID: "claude-opus-5-6" })
    expect(JSON.stringify(result)).not.toContain('"type":"reasoning"')
    expect(JSON.stringify(result)).not.toContain("sig")
  })

  test("omits provider metadata when assistant model differs", async () => {
    const userID = "m-user"
    const assistantID = "m-assistant"

    const input: SessionV1.WithParts[] = [
      {
        info: userInfo(userID),
        parts: [
          {
            ...basePart(userID, "u1"),
            type: "text",
            text: "run tool",
          },
        ] as SessionV1.Part[],
      },
      {
        info: assistantInfo(assistantID, userID, undefined, { providerID: "other", modelID: "other" }),
        parts: [
          {
            ...basePart(assistantID, "a1"),
            type: "text",
            text: "done",
            metadata: { openai: { assistant: "meta" } },
          },
          {
            ...basePart(assistantID, "a2"),
            type: "reasoning",
            text: "thinking",
            metadata: { openai: { reasoning: "meta" } },
            time: { start: 0 },
          },
          {
            ...basePart(assistantID, "a3"),
            type: "tool",
            callID: "call-1",
            tool: "bash",
            state: {
              status: "completed",
              input: { cmd: "ls" },
              output: "ok",
              title: "Bash",
              metadata: {},
              time: { start: 0, end: 1 },
            },
            metadata: { openai: { tool: "meta" } },
          },
        ] as SessionV1.Part[],
      },
    ]

    expect(await MessageV2.toModelMessages(input, model)).toStrictEqual([
      {
        role: "user",
        content: [{ type: "text", text: "run tool" }],
      },
      {
        role: "assistant",
        content: [
          { type: "text", text: "done" },
          { type: "text", text: "thinking" },
          {
            type: "tool-call",
            toolCallId: "call-1",
            toolName: "bash",
            input: { cmd: "ls" },
            providerExecuted: undefined,
          },
        ],
      },
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "call-1",
            toolName: "bash",
            output: { type: "text", value: "ok" },
          },
        ],
      },
    ])
  })

  test("replaces compacted tool output with placeholder", async () => {
    const userID = "m-user"
    const assistantID = "m-assistant"

    const input: SessionV1.WithParts[] = [
      {
        info: userInfo(userID),
        parts: [
          {
            ...basePart(userID, "u1"),
            type: "text",
            text: "run tool",
          },
        ] as SessionV1.Part[],
      },
      {
        info: assistantInfo(assistantID, userID),
        parts: [
          {
            ...basePart(assistantID, "a1"),
            type: "tool",
            callID: "call-1",
            tool: "bash",
            state: {
              status: "completed",
              input: { cmd: "ls" },
              output: "this should be cleared",
              title: "Bash",
              metadata: {},
              time: { start: 0, end: 1, compacted: 1 },
            },
          },
        ] as SessionV1.Part[],
      },
    ]

    expect(await MessageV2.toModelMessages(input, model)).toStrictEqual([
      {
        role: "user",
        content: [{ type: "text", text: "run tool" }],
      },
      {
        role: "assistant",
        content: [
          {
            type: "tool-call",
            toolCallId: "call-1",
            toolName: "bash",
            input: { cmd: "ls" },
            providerExecuted: undefined,
          },
        ],
      },
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "call-1",
            toolName: "bash",
            output: { type: "text", value: "[Old tool result content cleared]" },
          },
        ],
      },
    ])
  })

  test("truncates tool output when requested", async () => {
    const userID = "m-user"
    const assistantID = "m-assistant"

    const input: SessionV1.WithParts[] = [
      {
        info: userInfo(userID),
        parts: [
          {
            ...basePart(userID, "u1"),
            type: "text",
            text: "run tool",
          },
        ] as SessionV1.Part[],
      },
      {
        info: assistantInfo(assistantID, userID),
        parts: [
          {
            ...basePart(assistantID, "a1"),
            type: "tool",
            callID: "call-1",
            tool: "bash",
            state: {
              status: "completed",
              input: { cmd: "ls" },
              output: "abcdefghij",
              title: "Shell",
              metadata: {},
              time: { start: 0, end: 1 },
            },
          },
        ] as SessionV1.Part[],
      },
    ]

    expect(await MessageV2.toModelMessages(input, model, { toolOutputMaxChars: 4 })).toStrictEqual([
      {
        role: "user",
        content: [{ type: "text", text: "run tool" }],
      },
      {
        role: "assistant",
        content: [
          {
            type: "tool-call",
            toolCallId: "call-1",
            toolName: "bash",
            input: { cmd: "ls" },
            providerExecuted: undefined,
          },
        ],
      },
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "call-1",
            toolName: "bash",
            output: {
              type: "text",
              value: "abcd\n[Tool output truncated for compaction: omitted 6 chars]",
            },
          },
        ],
      },
    ])
  })

  test("converts assistant tool error into error-text tool result", async () => {
    const userID = "m-user"
    const assistantID = "m-assistant"

    const input: SessionV1.WithParts[] = [
      {
        info: userInfo(userID),
        parts: [
          {
            ...basePart(userID, "u1"),
            type: "text",
            text: "run tool",
          },
        ] as SessionV1.Part[],
      },
      {
        info: assistantInfo(assistantID, userID),
        parts: [
          {
            ...basePart(assistantID, "a1"),
            type: "tool",
            callID: "call-1",
            tool: "bash",
            state: {
              status: "error",
              input: { cmd: "ls" },
              error: "nope",
              time: { start: 0, end: 1 },
              metadata: {},
            },
            metadata: { openai: { tool: "meta" } },
          },
        ] as SessionV1.Part[],
      },
    ]

    expect(await MessageV2.toModelMessages(input, model)).toStrictEqual([
      {
        role: "user",
        content: [{ type: "text", text: "run tool" }],
      },
      {
        role: "assistant",
        content: [
          {
            type: "tool-call",
            toolCallId: "call-1",
            toolName: "bash",
            input: { cmd: "ls" },
            providerExecuted: undefined,
            providerOptions: { openai: { tool: "meta" } },
          },
        ],
      },
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "call-1",
            toolName: "bash",
            output: { type: "error-text", value: "nope" },
            providerOptions: { openai: { tool: "meta" } },
          },
        ],
      },
    ])
  })

  test("forwards partial bash output for aborted tool calls", async () => {
    const userID = "m-user"
    const assistantID = "m-assistant"
    const output = [
      "31403",
      "12179",
      "4575",
      "",
      "<shell_metadata>",
      "User aborted the command",
      "</shell_metadata>",
    ].join("\n")

    const input: SessionV1.WithParts[] = [
      {
        info: userInfo(userID),
        parts: [
          {
            ...basePart(userID, "u1"),
            type: "text",
            text: "run tool",
          },
        ] as SessionV1.Part[],
      },
      {
        info: assistantInfo(assistantID, userID),
        parts: [
          {
            ...basePart(assistantID, "a1"),
            type: "tool",
            callID: "call-1",
            tool: "bash",
            state: {
              status: "error",
              input: { command: "for i in {1..20}; do print -- $RANDOM; sleep 1; done" },
              error: "Tool execution aborted",
              metadata: { interrupted: true, output },
              time: { start: 0, end: 1 },
            },
          },
        ] as SessionV1.Part[],
      },
    ]

    expect(await MessageV2.toModelMessages(input, model)).toStrictEqual([
      {
        role: "user",
        content: [{ type: "text", text: "run tool" }],
      },
      {
        role: "assistant",
        content: [
          {
            type: "tool-call",
            toolCallId: "call-1",
            toolName: "bash",
            input: { command: "for i in {1..20}; do print -- $RANDOM; sleep 1; done" },
            providerExecuted: undefined,
          },
        ],
      },
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "call-1",
            toolName: "bash",
            output: { type: "text", value: output },
          },
        ],
      },
    ])
  })

  test("filters assistant messages with non-abort errors", async () => {
    const assistantID = "m-assistant"

    const input: SessionV1.WithParts[] = [
      {
        info: assistantInfo(
          assistantID,
          "m-parent",
          new SessionV1.APIError({ message: "boom", isRetryable: true }).toObject() as SessionV1.APIError,
        ),
        parts: [
          {
            ...basePart(assistantID, "a1"),
            type: "text",
            text: "should not render",
          },
        ] as SessionV1.Part[],
      },
    ]

    expect(await MessageV2.toModelMessages(input, model)).toStrictEqual([])
  })

  describe("a step that ended with an error", () => {
    const failed = new SessionV1.APIError({ message: "boom", isRetryable: false }).toObject() as SessionV1.APIError
    const id = "m-assistant"
    const step = (parts: object[], info: Partial<SessionV1.Assistant> = {}): SessionV1.WithParts => ({
      info: { ...assistantInfo(id, "m-user", failed), ...info },
      parts: parts.map((part, index) => ({ ...basePart(id, `a${index}`), ...part })) as SessionV1.Part[],
    })
    const tool = (callID: string, state: object) => ({ type: "tool", callID, tool: "bash", state })
    const completed = tool("call-done", {
      status: "completed", input: { command: "send" }, output: "sent", title: "", metadata: {}, time: { start: 1, end: 2 },
    })
    const call = (toolCallId: string, input: object) => ({
      type: "tool-call", toolCallId, toolName: "bash", input, providerExecuted: undefined,
    })
    const result = (toolCallId: string, type: string, value: string) => ({
      type: "tool-result", toolCallId, toolName: "bash", output: { type, value },
    })

    test("keeps its text and its calls, whether they completed, failed or were cut off", async () => {
      const messages = await MessageV2.toModelMessages([step([
        { type: "step-start" },
        { type: "text", text: "sending" },
        completed,
        tool("call-failed", { status: "error", input: { command: "fail" }, error: "nope", time: { start: 1, end: 1 } }),
        tool("call-cut", {
          status: "error", input: { command: "slow" }, error: "Tool execution aborted",
          metadata: { interrupted: true }, time: { start: 1, end: 400 },
        }),
        tool("call-running", { status: "running", input: { command: "killed" }, time: { start: 1 } }),
      ])], model)

      expect(messages).toEqual([
        {
          role: "assistant",
          content: [
            { type: "text", text: "sending" },
            call("call-done", { command: "send" }),
            call("call-failed", { command: "fail" }),
            call("call-cut", { command: "slow" }),
            call("call-running", { command: "killed" }),
          ],
        },
        {
          role: "tool",
          content: [
            result("call-done", "text", "sent"),
            result("call-failed", "error-text", "nope"),
            result("call-cut", "error-text", "Tool execution aborted"),
            result("call-running", "error-text", "[Tool execution was interrupted]"),
          ],
        },
      ] as unknown as ModelMessage[])
    })

    test("stays out when none of its calls ever started", async () => {
      const messages = await MessageV2.toModelMessages([step([
        { type: "step-start" },
        { type: "text", text: "about to" },
        tool("call-pending", { status: "pending", input: {}, raw: "" }),
        // What the processor makes of a call whose input was still streaming.
        tool("call-unsent", {
          status: "error", input: {}, error: "Tool execution aborted", metadata: { interrupted: true }, time: { start: 7, end: 7 },
        }),
      ])], model)
      expect(messages).toEqual([])
    })

    for (const [name, state] of [
      ["as its cleanup leaves it", {
        status: "error", input: {}, error: "Tool execution aborted", time: { start: 7, end: 7 },
        metadata: { interrupted: true, engine: { phase: "running", snapshotWaitMs: 0, executionStartedAt: 1 } },
      }],
      ["as a killed engine leaves it", {
        status: "pending", input: {}, raw: "", metadata: { engine: { phase: "running", snapshotWaitMs: 0, executionStartedAt: 1 } },
      }],
    ] as const) {
      test(`keeps a call that ran though its event was lost, ${name}`, async () => {
        const messages = await MessageV2.toModelMessages([step([{ type: "step-start" }, tool("call-lost", state)])], model)
        expect(messages.map((msg) => msg.role)).toEqual(["assistant", "tool"])
      })
    }

    test("loses a call the model had not finished sending, and the reasoning that led only to it", async () => {
      const unfinished = (metadata: Record<string, unknown>) => tool("call-half", {
        status: "error", input: {}, error: "Tool execution aborted", metadata: { interrupted: true, ...metadata }, time: { start: 7, end: 7 },
      })
      const read = async (metadata: Record<string, unknown>, info?: Partial<SessionV1.Assistant>) =>
        (await MessageV2.toModelMessages([step([
          { type: "step-start" },
          completed,
          { type: "reasoning", text: "next I will", time: { start: 2, end: 3 } },
          unfinished(metadata),
        ], info)], model)).flatMap((message) => (typeof message.content === "string" ? [] : message.content.map((part) =>
          "toolCallId" in part ? `${part.type} ${part.toolCallId}` : part.type)))
      // The step may also have ended well.
      for (const info of [undefined, { error: undefined, finish: "tool-calls" }, { error: undefined, finish: "stop" }]) {
        expect(await read({ incomplete: true }, info)).toEqual(["tool-call call-done", "tool-result call-done"])
        // One stored before calls were marked keeps its place, and the provider's cache with it.
        expect(await read({}, info)).toEqual([
          "tool-call call-done", "reasoning", "tool-call call-half", "tool-result call-done", "tool-result call-half",
        ])
      }
    })

    test("stays out while its only call still waited for the snapshot", async () => {
      const messages = await MessageV2.toModelMessages([step([tool("call-waiting", {
        status: "error", input: {}, error: "Tool execution aborted", time: { start: 7, end: 7 },
        metadata: { interrupted: true, engine: { phase: "waiting-for-snapshot", snapshotWaitStartedAt: 1 } },
      })])], model)
      expect(messages).toEqual([])
    })

    test("a summary is read once it has a finish, and never before, whatever it holds", async () => {
      const read = async (info: Record<string, unknown>) =>
        JSON.stringify(await MessageV2.toModelMessages([step([{ type: "text", text: "half a summary" }], { summary: true, error: undefined, ...info })], model))
      expect(await read({ finish: undefined })).toBe("[]")
      expect(await read({ finish: "unknown" })).toContain("half a summary")
    })

    test("a compaction's request is read only with its finished summary", async () => {
      const request = { info: userInfo("m-user"), parts: [{ ...basePart("m-user", "c1"), type: "compaction", auto: true }] } as SessionV1.WithParts
      const summary = (info: Record<string, unknown>) => step([{ type: "text", text: "a summary" }], { summary: true, error: undefined, ...info })
      const read = async (...answers: SessionV1.WithParts[]) => JSON.stringify(await MessageV2.toModelMessages([request, ...answers], model))
      expect(await read()).toBe("[]")
      expect(await read(summary({ finish: undefined }))).toBe("[]")
      expect(await read(summary({ error: failed, finish: "error" }), summary({ finish: undefined }))).toBe("[]")
      expect(await read(summary({ id: "m-unfinished", finish: undefined }), summary({ finish: "stop" }))).toContain("What did we do so far?")
    })

    test("stays out as a failed compaction, whatever it holds", async () => {
      expect(await MessageV2.toModelMessages([step([completed], { summary: true })], model)).toEqual([])
    })

    for (const [provider, metadata] of [
      ["Claude, before its signature", undefined],
      ["Claude, with its signature", { anthropic: { signature: "sig" } }],
      ["OpenAI", { openai: { itemId: "rs_1", reasoningEncryptedContent: "secret" } }],
    ] as const) {
      test(`loses reasoning nothing came after: ${provider}`, async () => {
        const signed = { anthropic: { signature: "first" } }
        const messages = await MessageV2.toModelMessages([step([
          { type: "step-start" },
          { type: "reasoning", text: "thinking", metadata: signed, time: { start: 0, end: 1 } },
          completed,
          { type: "reasoning", text: "cut off", metadata, time: { start: 2, end: 3 } },
          { type: "text", text: "" },
          { type: "patch", hash: "abc", files: ["notes.txt"] },
        ])], model)
        expect(messages).toEqual([
          {
            role: "assistant",
            content: [
              { type: "reasoning", text: "thinking", providerOptions: signed },
              call("call-done", { command: "send" }),
            ],
          },
          { role: "tool", content: [result("call-done", "text", "sent")] },
        ] as unknown as ModelMessage[])
      })
    }
  })

  for (const [name, error, note] of [
    ["stored now says that it may have run", MessageV2.INTERRUPTED_CALL, `\n\n${MessageV2.INTERRUPTED_CALL}`],
    ["stored earlier reads as it always did", "Tool execution aborted", ""],
  ]) {
    test(`the output of an interrupted call ${name}`, async () => {
      const id = "m-assistant"
      const messages = await MessageV2.toModelMessages([{
        info: { ...assistantInfo(id, "m-user"), finish: "tool-calls" },
        parts: [{ ...basePart(id, "a1"), type: "tool", callID: "call-1", tool: "bash", state: {
          status: "error", input: {}, error, metadata: { interrupted: true, output: "half of it" }, time: { start: 1, end: 400 },
        } }] as SessionV1.Part[],
      }], model)
      expect(messages.at(-1)).toMatchObject({ content: [{ output: { type: "text", value: `half of it${note}` } }] })
    })
  }

  for (const retried of [true, false]) {
    test(`a step that ended without an error ${retried ? "loses" : "keeps"} its last reasoning when its stream ${retried ? "broke" : "ended"}`, async () => {
      const id = "m-assistant"
      const parts = [
        { type: "tool", callID: "call-1", tool: "bash", state: {
          status: "completed", input: {}, output: "sent", title: "", metadata: {}, time: { start: 1, end: 2 },
        } },
        { type: "reasoning", text: "cut off", metadata: {}, time: { start: 2, end: 3 } },
        ...(retried ? [{ type: "retry", attempt: 1, error: new SessionV1.APIError({ message: "boom", isRetryable: true }).toObject(), time: { created: 3 } }] : []),
      ]
      const messages = await MessageV2.toModelMessages([{
        info: { ...assistantInfo(id, "m-user"), finish: "tool-calls" },
        parts: parts.map((part, index) => ({ ...basePart(id, `a${index}`), ...part })) as SessionV1.Part[],
      }], model)
      expect(JSON.stringify(messages).includes("cut off")).toBe(!retried)
      expect(JSON.stringify(messages)).toContain("sent")
    })
  }

  test("a step a killed engine left loses reasoning nothing came after and keeps the rest", async () => {
    const step = (id: string, parts: object[]): SessionV1.WithParts => ({
      info: assistantInfo(id, "m-user"),
      parts: parts.map((part, index) => ({ ...basePart(id, `${id}-${index}`), ...part })) as SessionV1.Part[],
    })
    const cutOff = { type: "reasoning", text: "cut off", metadata: {}, time: { start: 2 } }
    const messages = await MessageV2.toModelMessages([
      step("m-text", [{ type: "step-start" }, { type: "text", text: "about to" }, cutOff]),
      step("m-reasoning", [{ type: "step-start" }, cutOff]),
    ], model)
    expect(messages).toEqual([
      { role: "assistant", content: [{ type: "text", text: "about to" }] },
    ] as unknown as ModelMessage[])
  })

  test("includes aborted assistant messages only when they have non-step-start/reasoning content", async () => {
    const assistantID1 = "m-assistant-1"
    const assistantID2 = "m-assistant-2"

    const aborted = new SessionV1.AbortedError({
      message: "aborted",
    }).toObject() as SessionV1.Assistant["error"]

    const input: SessionV1.WithParts[] = [
      {
        info: assistantInfo(assistantID1, "m-parent", aborted),
        parts: [
          {
            ...basePart(assistantID1, "a1"),
            type: "reasoning",
            text: "thinking",
            time: { start: 0 },
          },
          {
            ...basePart(assistantID1, "a2"),
            type: "text",
            text: "partial answer",
          },
        ] as SessionV1.Part[],
      },
      {
        info: assistantInfo(assistantID2, "m-parent", aborted),
        parts: [
          {
            ...basePart(assistantID2, "b1"),
            type: "step-start",
          },
          {
            ...basePart(assistantID2, "b2"),
            type: "reasoning",
            text: "thinking",
            time: { start: 0 },
          },
        ] as SessionV1.Part[],
      },
    ]

    expect(await MessageV2.toModelMessages(input, model)).toStrictEqual([
      {
        role: "assistant",
        content: [
          { type: "reasoning", text: "thinking", providerOptions: undefined },
          { type: "text", text: "partial answer" },
        ],
      },
    ])
  })

  test("preserves OpenRouter reasoning details through provider transform", async () => {
    const assistantID = "m-assistant"
    const openrouterModel: Provider.Model = {
      ...model,
      id: ModelV2.ID.make("deepseek/deepseek-v4-pro"),
      providerID: ProviderV2.ID.make("openrouter"),
      api: {
        id: "deepseek/deepseek-v4-pro",
        url: "https://openrouter.ai/api/v1",
        npm: "@openrouter/ai-sdk-provider",
      },
      capabilities: {
        ...model.capabilities,
        reasoning: true,
        interleaved: { field: "reasoning_details" },
      },
    }
    const reasoningDetails = [
      {
        type: "reasoning.text",
        text: "thinking",
        format: "unknown",
        index: 0,
      },
    ]
    const input: SessionV1.WithParts[] = [
      {
        info: assistantInfo(assistantID, "m-parent", undefined, {
          providerID: openrouterModel.providerID,
          modelID: openrouterModel.id,
        }),
        parts: [
          {
            ...basePart(assistantID, "a1"),
            type: "reasoning",
            text: "thinking",
            time: { start: 0 },
            metadata: {
              openrouter: {
                reasoning_details: reasoningDetails,
              },
            },
          },
          {
            ...basePart(assistantID, "a2"),
            type: "text",
            text: "answer",
          },
        ] as SessionV1.Part[],
      },
    ]

    expect(
      ProviderTransform.message(await MessageV2.toModelMessages(input, openrouterModel), openrouterModel, {}),
    ).toStrictEqual([
      {
        role: "assistant",
        content: [
          {
            type: "reasoning",
            text: "thinking",
            providerOptions: {
              openrouter: {
                reasoning_details: reasoningDetails,
              },
            },
          },
          { type: "text", text: "answer" },
        ],
      },
    ])
  })

  test("splits assistant messages on step-start boundaries", async () => {
    const assistantID = "m-assistant"

    const input: SessionV1.WithParts[] = [
      {
        info: assistantInfo(assistantID, "m-parent"),
        parts: [
          {
            ...basePart(assistantID, "p1"),
            type: "text",
            text: "first",
          },
          {
            ...basePart(assistantID, "p2"),
            type: "step-start",
          },
          {
            ...basePart(assistantID, "p3"),
            type: "text",
            text: "second",
          },
        ] as SessionV1.Part[],
      },
    ]

    expect(await MessageV2.toModelMessages(input, model)).toStrictEqual([
      {
        role: "assistant",
        content: [{ type: "text", text: "first" }],
      },
      {
        role: "assistant",
        content: [{ type: "text", text: "second" }],
      },
    ])
  })

  test("drops messages that only contain step-start parts", async () => {
    const assistantID = "m-assistant"

    const input: SessionV1.WithParts[] = [
      {
        info: assistantInfo(assistantID, "m-parent"),
        parts: [
          {
            ...basePart(assistantID, "p1"),
            type: "step-start",
          },
        ] as SessionV1.Part[],
      },
    ]

    expect(await MessageV2.toModelMessages(input, model)).toStrictEqual([])
  })

  test("converts pending/running tool calls to error results to prevent dangling tool_use", async () => {
    const userID = "m-user"
    const assistantID = "m-assistant"

    const input: SessionV1.WithParts[] = [
      {
        info: userInfo(userID),
        parts: [
          {
            ...basePart(userID, "u1"),
            type: "text",
            text: "run tool",
          },
        ] as SessionV1.Part[],
      },
      {
        info: assistantInfo(assistantID, userID),
        parts: [
          {
            ...basePart(assistantID, "a1"),
            type: "tool",
            callID: "call-pending",
            tool: "bash",
            state: {
              status: "pending",
              input: { cmd: "ls" },
              raw: "",
            },
          },
          {
            ...basePart(assistantID, "a2"),
            type: "tool",
            callID: "call-running",
            tool: "read",
            state: {
              status: "running",
              input: { path: "/tmp" },
              time: { start: 0 },
            },
          },
        ] as SessionV1.Part[],
      },
    ]

    const result = await MessageV2.toModelMessages(input, model)

    expect(result).toStrictEqual([
      {
        role: "user",
        content: [{ type: "text", text: "run tool" }],
      },
      {
        role: "assistant",
        content: [
          {
            type: "tool-call",
            toolCallId: "call-pending",
            toolName: "bash",
            input: { cmd: "ls" },
            providerExecuted: undefined,
          },
          {
            type: "tool-call",
            toolCallId: "call-running",
            toolName: "read",
            input: { path: "/tmp" },
            providerExecuted: undefined,
          },
        ],
      },
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "call-pending",
            toolName: "bash",
            output: { type: "error-text", value: "[Tool execution was interrupted]" },
          },
          {
            type: "tool-result",
            toolCallId: "call-running",
            toolName: "read",
            output: { type: "error-text", value: "[Tool execution was interrupted]" },
          },
        ],
      },
    ])
  })

  test("substitutes space for empty text between signed reasoning blocks", async () => {
    // Reproduces the bug pattern: [reasoning(sig), text(""), reasoning(sig), text(full)]
    const assistantID = "m-assistant"
    const input: SessionV1.WithParts[] = [
      {
        info: assistantInfo(assistantID, "m-parent"),
        parts: [
          { ...basePart(assistantID, "p1"), type: "step-start" },
          {
            ...basePart(assistantID, "p2"),
            type: "reasoning",
            text: "thinking-one",
            metadata: { anthropic: { signature: "sig1" } },
          },
          { ...basePart(assistantID, "p3"), type: "text", text: "" },
          { ...basePart(assistantID, "p4"), type: "step-start" },
          {
            ...basePart(assistantID, "p5"),
            type: "reasoning",
            text: "thinking-two",
            metadata: { anthropic: { signature: "sig2" } },
          },
          { ...basePart(assistantID, "p6"), type: "text", text: "the answer" },
        ] as SessionV1.Part[],
      },
    ]

    const result = await MessageV2.toModelMessages(input, model)

    // step-start splits into two assistant messages; SDK's groupIntoBlocks merges them later
    expect(result).toHaveLength(2)
    expect((result[0].content as any[]).find((p) => p.type === "text").text).toBe(" ")
    expect((result[1].content as any[]).find((p) => p.type === "text").text).toBe("the answer")
  })

  test("leaves empty text alone when reasoning signature is under 'bedrock' namespace", async () => {
    // Bedrock signed reasoning is preserved as reasoning metadata, but unlike the
    // direct Anthropic path we do not preserve empty text separators for Bedrock.
    const assistantID = "m-assistant-bedrock"
    const input: SessionV1.WithParts[] = [
      {
        info: assistantInfo(assistantID, "m-parent"),
        parts: [
          {
            ...basePart(assistantID, "p1"),
            type: "reasoning",
            text: "thinking-bedrock",
            metadata: { bedrock: { signature: "bedrock-sig" } },
          },
          { ...basePart(assistantID, "p2"), type: "text", text: "" },
          { ...basePart(assistantID, "p3"), type: "text", text: "answer" },
        ] as SessionV1.Part[],
      },
    ]

    const result = await MessageV2.toModelMessages(input, model)

    expect(result).toHaveLength(1)
    const texts = (result[0].content as any[]).filter((p) => p.type === "text")
    expect(texts.map((t) => t.text)).toStrictEqual(["", "answer"])
  })

  test("leaves empty text alone when reasoning has no Anthropic signature", async () => {
    // Non-Anthropic providers' reasoning doesn't position-validate, so empty text
    // should be filtered normally rather than substituted.
    const assistantID = "m-assistant-unsigned"
    const input: SessionV1.WithParts[] = [
      {
        info: assistantInfo(assistantID, "m-parent"),
        parts: [
          { ...basePart(assistantID, "p1"), type: "reasoning", text: "thinking" },
          { ...basePart(assistantID, "p2"), type: "text", text: "" },
          { ...basePart(assistantID, "p3"), type: "text", text: "answer" },
        ] as SessionV1.Part[],
      },
    ]

    const result = await MessageV2.toModelMessages(input, model)

    expect(result).toHaveLength(1)
    const texts = (result[0].content as any[]).filter((p) => p.type === "text")
    expect(texts.map((t) => t.text)).toStrictEqual(["", "answer"])
  })

  test("leaves empty text alone in assistant messages without reasoning", async () => {
    const assistantID = "m-assistant-no-reasoning"
    const input: SessionV1.WithParts[] = [
      {
        info: assistantInfo(assistantID, "m-parent"),
        parts: [
          { ...basePart(assistantID, "p1"), type: "text", text: "" },
          { ...basePart(assistantID, "p2"), type: "text", text: "hello" },
        ] as SessionV1.Part[],
      },
    ]

    const result = await MessageV2.toModelMessages(input, model)

    expect(result).toHaveLength(1)
    const texts = (result[0].content as any[]).filter((p) => p.type === "text")
    expect(texts.map((t) => t.text)).toStrictEqual(["", "hello"])
  })
})

describe("session.message-v2.interruptedCall", () => {
  const cutOff = (tool: string, jobId: string) => {
    const part = {
      id: "prt_cut",
      sessionID: "ses_cut",
      messageID: "msg_cut",
      type: "tool",
      callID: "call_cut",
      tool,
      state: { status: "running", input: {}, metadata: { background: true, jobId }, time: { start: 0 } },
    } as unknown as SessionV1.ToolPart
    return Effect.runSync(MessageV2.interruptedCall(part))
  }

  test("a moved command or call goes on, while a promoted subagent has ended with the turn", () => {
    expect(cutOff("bash", "bash_1")).toContain("still running in the background as bash_1")
    expect(cutOff("task", "job_1")).toContain("still running in the background as job_1")
    expect(cutOff("task", "ses_child")).toBe(MessageV2.INTERRUPTED_CALL)
  })
})

describe("session.message-v2.boundImages", () => {
  const image = (mib: number, filename: string): ModelMessage => ({
    role: "user",
    content: [{ type: "file", mediaType: "image/png", filename, data: "a".repeat(mib * 1024 * 1024) }],
  })
  const removed = (messages: ModelMessage[]) =>
    messages.filter((message) => (message.content as Array<{ type: string }>)[0]?.type === "text").length

  test("preserves images below the trigger", () => {
    const messages = [image(1, "small.png")]
    expect(MessageV2.boundImages(messages)).toBe(messages)
  })

  test("replaces oldest images until the retained payload reaches the target", () => {
    const text: ModelMessage = { role: "user", content: [{ type: "text", text: "plain" }] }
    const third = image(9, "third.png")
    const messages = [image(9, "first.png"), text, image(9, "second.png"), third]
    const result = MessageV2.boundImages(messages)

    expect(result[0]?.content).toEqual([{ type: "text", text: expect.stringContaining("image was removed") }])
    expect(result[1]).toBe(text)
    expect(result[2]?.content).toEqual([{ type: "text", text: expect.stringContaining("image was removed") }])
    expect(result[3]).toBe(third)
  })

  test("keeps the replaced prefix stable as new images arrive, so the prompt cache survives", () => {
    const history = Array.from({ length: 9 }, (_, i) => image(3, `${i}.png`))

    // 27 MiB passes the 25 MiB trigger: the oldest four go, leaving 15 MiB.
    expect(removed(MessageV2.boundImages(history))).toBe(4)
    // The cut holds until the kept payload passes the trigger again.
    expect(removed(MessageV2.boundImages([...history, image(3, "9.png")]))).toBe(4)
    expect(removed(MessageV2.boundImages([...history, ...[9, 10, 11].map((i) => image(3, `${i}.png`))]))).toBe(4)
    expect(removed(MessageV2.boundImages([...history, ...[9, 10, 11, 12].map((i) => image(3, `${i}.png`))]))).toBe(8)
  })

  test("replaces images nested in tool results", () => {
    const data = "a".repeat(13 * 1024 * 1024)
    const result = MessageV2.boundImages([
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "call-1",
            toolName: "read",
            output: {
              type: "content",
              value: [
                { type: "media", mediaType: "image/png", data },
                { type: "media", mediaType: "image/png", data },
              ],
            },
          },
        ],
      },
    ])

    expect(result[0]?.content).toMatchObject([
      {
        type: "tool-result",
        output: { type: "content", value: [{ type: "text" }, { type: "media", mediaType: "image/png" }] },
      },
    ])
  })

  test("bounds tool-result images re-sent as synthetic user messages for OpenAI-compatible providers", async () => {
    const compatibleModel: Provider.Model = {
      ...model,
      api: { ...model.api, npm: "@ai-sdk/openai-compatible" },
      capabilities: { ...model.capabilities, attachment: true, input: { ...model.capabilities.input, image: true } },
    }
    const userID = "m-user-bound"
    const input: SessionV1.WithParts[] = [
      {
        info: userInfo(userID),
        parts: [{ ...basePart(userID, "u1-bound"), type: "text", text: "read the screenshots" }] as SessionV1.Part[],
      },
      ...[1, 2].map((turn) => {
        const assistantID = `m-assistant-bound-${turn}`
        return {
          info: assistantInfo(assistantID, userID),
          parts: [
            {
              ...basePart(assistantID, `a-bound-${turn}`),
              type: "tool",
              callID: `call-bound-${turn}`,
              tool: "read",
              state: {
                status: "completed",
                input: { filePath: `/tmp/screenshot-${turn}.png` },
                output: "Image read successfully",
                title: "Read",
                metadata: {},
                time: { start: 0, end: 1 },
                attachments: [
                  {
                    ...basePart(assistantID, `file-bound-${turn}`),
                    type: "file",
                    mime: "image/png",
                    filename: `screenshot-${turn}.png`,
                    url: `data:image/png;base64,${"a".repeat(13 * 1024 * 1024)}`,
                  },
                ],
              },
            },
          ] as SessionV1.Part[],
        }
      }),
    ]

    const synthetic = (await MessageV2.toModelMessages(input, compatibleModel)).filter(
      (message) =>
        message.role === "user" &&
        Array.isArray(message.content) &&
        message.content[0]?.type === "text" &&
        message.content[0].text === MessageV2.SYNTHETIC_ATTACHMENT_PROMPT,
    )

    expect(synthetic.map((message) => message.content.slice(1))).toMatchObject([
      [{ type: "text", text: expect.stringContaining("image was removed") }],
      [{ type: "file", filename: "screenshot-2.png" }],
    ])
  })
})

describe("session.message-v2.fromError", () => {
  test("serializes context_length_exceeded as ContextOverflowError", () => {
    const error = { code: "context_length_exceeded" }
    for (const input of [
      { type: "error", error },
      { type: "response.failed", response: { status: "failed", error } },
    ]) {
      const result = MessageV2.fromError(input, { providerID })

      expect(result).toStrictEqual({
        name: "ContextOverflowError",
        data: {
          message: "Input exceeds context window of this model",
          responseBody: JSON.stringify(input),
        },
      })
    }
  })

  test("serializes response error codes", () => {
    const cases = [
      {
        code: "insufficient_quota",
        message: "Quota exceeded. Check your plan and billing details.",
      },
      {
        code: "usage_not_included",
        message: "To use Codex with your ChatGPT plan, upgrade to Plus: https://chatgpt.com/explore/plus.",
      },
      {
        code: "invalid_prompt",
        message: "Invalid prompt from test",
      },
      {
        code: "cyber_policy",
        message: "This content was flagged for possible cybersecurity risk.",
      },
    ]

    cases.forEach((item) => {
      const error = {
        code: item.code,
        message: item.code === "invalid_prompt" || item.code === "cyber_policy" ? item.message : undefined,
      }
      for (const input of [
        { type: "error", error },
        { type: "response.failed", response: { status: "failed", error } },
      ]) {
        const result = MessageV2.fromError(input, { providerID })

        expect(result).toStrictEqual({
          name: "APIError",
          data: {
            message: item.message,
            isRetryable: false,
            responseBody: JSON.stringify(input),
          },
        })
      }
    })
  })

  test("serializes OpenAI response server_error stream chunks as retryable APIError", () => {
    const body = {
      type: "error",
      sequence_number: 2,
      error: {
        type: "server_error",
        code: "server_error",
        message:
          "An error occurred while processing your request. You can retry your request, or contact us through our help center at help.openai.com if the error persists. Please include the request ID req_77eccd008d984bf6bf82d1b2c2b68715 in your message.",
        param: null,
      },
    }
    const result = MessageV2.fromError({ message: JSON.stringify(body) }, { providerID })

    expect(result).toStrictEqual({
      name: "APIError",
      data: {
        message: body.error.message,
        isRetryable: true,
        responseBody: JSON.stringify(body),
      },
    })
  })

  test("detects context overflow by the code in either event of the Responses API, whatever the sentence", () => {
    const error = { code: "context_length_exceeded", message: "Too much." }
    for (const event of [
      { type: "error", error },
      { type: "response.failed", response: { error } },
    ]) {
      const result = MessageV2.fromError(
        new APICallError({
          message: error.message,
          url: "https://example.com",
          requestBodyValues: {},
          statusCode: 400,
          responseBody: JSON.stringify(event),
        }),
        { providerID },
      )
      expect(SessionV1.ContextOverflowError.isInstance(result)).toBe(true)
    }
  })

  test("detects context overflow from APICallError provider messages", () => {
    const cases = [
      "prompt is too long: 213462 tokens > 200000 maximum",
      "Your input exceeds the context window of this model",
      "The input token count (1196265) exceeds the maximum number of tokens allowed (1048575)",
      "tokens in request more than max tokens allowed",
      "Please reduce the length of the messages or completion",
      "400 status code (no body)",
      "413 status code (no body)",
      "Request body too large",
      "multimodal data size is too large",
    ]

    cases.forEach((message) => {
      const error = new APICallError({
        message,
        url: "https://example.com",
        requestBodyValues: {},
        statusCode: 400,
        responseHeaders: { "content-type": "application/json" },
        isRetryable: false,
      })
      const result = MessageV2.fromError(error, { providerID })
      expect(SessionV1.ContextOverflowError.isInstance(result)).toBe(true)
    })
  })

  test("detects context overflow from context_length_exceeded code in response body", () => {
    const error = new APICallError({
      message: "Request failed",
      url: "https://example.com",
      requestBodyValues: {},
      statusCode: 422,
      responseHeaders: { "content-type": "application/json" },
      responseBody: JSON.stringify({
        error: {
          message: "Some message",
          type: "invalid_request_error",
          code: "context_length_exceeded",
        },
      }),
      isRetryable: false,
    })
    const result = MessageV2.fromError(error, { providerID })
    expect(SessionV1.ContextOverflowError.isInstance(result)).toBe(true)
  })

  test("does not classify 429 no body as context overflow", () => {
    const result = MessageV2.fromError(
      new APICallError({
        message: "429 status code (no body)",
        url: "https://example.com",
        requestBodyValues: {},
        statusCode: 429,
        responseHeaders: { "content-type": "application/json" },
        isRetryable: false,
      }),
      { providerID },
    )
    expect(SessionV1.ContextOverflowError.isInstance(result)).toBe(false)
    expect(SessionV1.APIError.isInstance(result)).toBe(true)
  })

  test("serializes unknown inputs", () => {
    const result = MessageV2.fromError(123, { providerID })

    expect(result).toStrictEqual({
      name: "UnknownError",
      data: {
        message: "123",
      },
    })
  })

  test("serializes tagged errors with their message", () => {
    const result = MessageV2.fromError(new Question.RejectedError(), { providerID })

    expect(result).toStrictEqual({
      name: "UnknownError",
      data: {
        message: "The user dismissed this question",
      },
    })
  })

  test("classifies ZlibError from fetch as retryable APIError", () => {
    const zlibError = new Error(
      'ZlibError fetching "https://opencode.cloudflare.dev/anthropic/messages". For more information, pass `verbose: true` in the second argument to fetch()',
    )
    ;(zlibError as any).code = "ZlibError"
    ;(zlibError as any).errno = 0
    ;(zlibError as any).path = ""

    const result = MessageV2.fromError(zlibError, { providerID })

    expect(SessionV1.APIError.isInstance(result)).toBe(true)
    expect((result as SessionV1.APIError).data.isRetryable).toBe(true)
    expect((result as SessionV1.APIError).data.message).toInclude("decompression")
  })

  test("classifies ZlibError as AbortedError when abort context is provided", () => {
    const zlibError = Object.assign(
      new Error(
        'ZlibError fetching "https://opencode.cloudflare.dev/anthropic/messages". For more information, pass `verbose: true` in the second argument to fetch()',
      ),
      { code: "ZlibError", errno: 0 },
    )

    const result = MessageV2.fromError(zlibError, {
      providerID,
      aborted: true,
      abort: { cause: "cancel", requester: "tui" },
    })

    expect(result).toEqual({
      name: "MessageAbortedError",
      data: { message: zlibError.message, cause: "cancel", requester: "tui" },
    })
  })
})

describe("session.message-v2.latest", () => {
  const TAIL_USER = MessageID.make("msg_001")
  const OVERFLOW_ASSISTANT = MessageID.make("msg_002")
  const COMPACTION_USER = MessageID.make("msg_003")
  const SUMMARY_ASSISTANT = MessageID.make("msg_004")
  const CONTINUE_USER = MessageID.make("msg_005")
  const NEW_COMPACTION_USER = MessageID.make("msg_006")

  const tailUser: SessionV1.WithParts = {
    info: userInfo(TAIL_USER),
    parts: [{ ...basePart(TAIL_USER, "p1"), type: "text", text: "original prompt" }] as SessionV1.Part[],
  }

  const overflowAssistant: SessionV1.WithParts = {
    info: {
      ...assistantInfo(OVERFLOW_ASSISTANT, TAIL_USER),
      finish: "tool-calls",
      tokens: { input: 280_000, output: 200, reasoning: 0, cache: { read: 0, write: 0 }, total: 280_200 },
    } as SessionV1.Assistant,
    parts: [],
  }

  const compactionUser: SessionV1.WithParts = {
    info: userInfo(COMPACTION_USER),
    parts: [
      {
        ...basePart(COMPACTION_USER, "p1"),
        type: "compaction",
        auto: true,
        tail_start_id: TAIL_USER,
      },
    ] as SessionV1.Part[],
  }

  const summaryAssistant: SessionV1.WithParts = {
    info: {
      ...assistantInfo(SUMMARY_ASSISTANT, COMPACTION_USER),
      summary: true,
      finish: "stop",
      tokens: { input: 150_000, output: 1_500, reasoning: 0, cache: { read: 0, write: 0 }, total: 151_500 },
    } as SessionV1.Assistant,
    parts: [],
  }

  const continueUser: SessionV1.WithParts = {
    info: userInfo(CONTINUE_USER),
    parts: [
      {
        ...basePart(CONTINUE_USER, "p1"),
        type: "text",
        text: "Continue if you have next steps...",
        synthetic: true,
        metadata: { compaction_continue: true },
      },
    ] as SessionV1.Part[],
  }

  test("selects latest messages by creation time when IDs are nonmonotonic", () => {
    const oldUser = { ...userInfo("msg_z_user"), time: { created: 100 } }
    const newUser = { ...userInfo("msg_a_user"), time: { created: 200 } }
    const oldAssistant = {
      ...assistantInfo("msg_z_assistant", oldUser.id),
      time: { created: 300 },
      finish: "stop",
    } as SessionV1.Assistant
    const newAssistant = {
      ...assistantInfo("msg_a_assistant", newUser.id),
      time: { created: 400 },
      finish: "stop",
    } as SessionV1.Assistant

    const state = MessageV2.latest([
      { info: newAssistant, parts: [] },
      { info: oldUser, parts: [] },
      { info: oldAssistant, parts: [] },
      { info: newUser, parts: [] },
    ])

    expect(state.user?.id).toBe(newUser.id)
    expect(state.assistant?.id).toBe(newAssistant.id)
    expect(state.finished?.id).toBe(newAssistant.id)
  })

  test("uses ID as a deterministic tie-breaker for equal creation times", () => {
    const lower = { ...userInfo("msg_a_user"), time: { created: 100 } }
    const higher = { ...userInfo("msg_z_user"), time: { created: 100 } }

    const state = MessageV2.latest([
      { info: higher, parts: [] },
      { info: lower, parts: [] },
    ])

    expect(state.user?.id).toBe(higher.id)
  })

  // Regression for double auto-compaction. The reorder in filterCompacted
  // (#27145) returns [compaction-user, summary, ...tail..., continue-user],
  // so picking lastFinished by array position landed on the pre-compaction
  // overflow assistant and bypassed the `summary !== true` overflow guard
  // in SessionPrompt.runLoop, firing a second compaction.create immediately.
  test("finished is the chronologically-latest finished assistant, not the array-latest", () => {
    const filtered = MessageV2.filterCompacted([
      continueUser,
      summaryAssistant,
      compactionUser,
      overflowAssistant,
      tailUser,
    ])

    const state = MessageV2.latest(filtered)

    expect(state.finished?.id).toBe(SUMMARY_ASSISTANT)
    expect(state.finished?.summary).toBe(true)
    expect(state.user?.id).toBe(CONTINUE_USER)
    expect(state.tasks).toEqual([])
  })

  // Stored: a prompt, a command, the compaction's request, a failed attempt, the command's result, the summary, a next prompt.
  for (const [name, tail, order] of [
    ["with the command in the kept tail", "msg_1_prompt", ["request", "failed", "summary", "prompt", "command", "result", "next"]],
    ["with a kept tail that starts at the command", "msg_2_command", ["request", "failed", "summary", "command", "result", "next"]],
    ["with a kept tail that starts behind the command", "msg_2b_note", ["request", "failed", "summary", "note", "result", "next"]],
    ["without a kept tail", undefined, ["request", "failed", "summary", "result", "next"]],
  ] as const) {
    test(`what was stored between a compaction's request and its summary comes behind both, ${name}`, () => {
      const user = (id: string, parts: Record<string, unknown>[]) => ({ info: userInfo(id),
        parts: parts.map((part, index) => ({ ...basePart(id, `p${index}`), ...part })) }) as SessionV1.WithParts
      const answer = (id: string, parentID: string, extra: Partial<SessionV1.Assistant>) => ({
        info: { ...assistantInfo(id, parentID), finish: "stop", ...extra } as SessionV1.Assistant, parts: [] }) as SessionV1.WithParts
      const stored = [
        user("msg_1_prompt", [{ type: "text", text: "the prompt" }]),
        user("msg_2_command", [{ type: "subtask", agent: "general", description: "inspect", prompt: "inspect" }]),
        ...(tail === "msg_2b_note" ? [user("msg_2b_note", [{ type: "text", text: "a note" }])] : []),
        user("msg_3_request", [{ type: "compaction", auto: false, tail_start_id: tail }]),
        answer("msg_4_failed", "msg_3_request", { summary: true, finish: "error", error: { name: "UnknownError", data: { message: "refused" } } as SessionV1.Assistant["error"] }),
        answer("msg_5_result", "msg_2_command", { finish: "tool-calls" }),
        answer("msg_6_summary", "msg_3_request", { summary: true }),
        user("msg_7_next", [{ type: "text", text: "the next prompt" }]),
      ]
      expect(MessageV2.filterCompacted(stored.toReversed()).map((msg) => String(msg.info.id).split("_")[2])).toEqual([...order])
    })
  }

  // Two compactions can wait together: the automatic one behind a command (R1) and a /compact typed while it runs (R2).
  describe("a newer compaction next to an older one", () => {
    const user = (id: string, part: Record<string, unknown>) =>
      ({ info: userInfo(id), parts: [{ ...basePart(id, "p"), ...part }] }) as SessionV1.WithParts
    const answer = (id: string, parentID: string, extra: Partial<SessionV1.Assistant> = {}) =>
      ({ info: { ...assistantInfo(id, parentID), finish: "stop", ...extra } as SessionV1.Assistant, parts: [] }) as SessionV1.WithParts
    const read = (stored: SessionV1.WithParts[]) => MessageV2.filterCompacted(stored.toReversed()).map((msg) => String(msg.info.id).slice(6))
    const both = (tail?: string) => [
      user("msg_1_work", { type: "text", text: "the work" }),
      user("msg_2_command", { type: "subtask", agent: "general", description: "inspect", prompt: "inspect" }),
      user("msg_3_R1", { type: "compaction", auto: true }),
      answer("msg_4_result", "msg_2_command", { finish: "tool-calls" }),
      user("msg_5_R2", { type: "compaction", auto: false, tail_start_id: tail }),
      answer("msg_6_S1", "msg_3_R1", { summary: true }),
      user("msg_7_C1", { type: "text", text: "go on" }),
      answer("msg_8_S2", "msg_5_R2", { summary: true }),
      user("msg_9_C2", { type: "text", text: "go on" }),
    ]

    // S1 was written without the command's result, so read after S2 it would list the command as still to do.
    test("the replaced summary is left out when its request is", () => {
      expect(read(both())).toEqual(["R2", "S2", "C1", "C2"])
      expect(read(both("msg_4_result"))).toEqual(["R2", "S2", "result", "C1", "C2"])
    })

    // Without its summary the request would count as waiting and run again.
    test("the replaced summary stands behind its request when the tail keeps that", () => {
      expect(read(both("msg_2_command"))).toEqual(["R2", "S2", "command", "R1", "S1", "result", "C1", "C2"])
    })

    test("the model is sent neither the replaced summary nor its request", () => {
      const sent = (stored: SessionV1.WithParts[]) => MessageV2.withoutReplacedCompactions(MessageV2.filterCompacted(stored.toReversed()))
        .map((msg) => String(msg.info.id).slice(6))
      expect(sent(both("msg_2_command"))).toEqual(["R2", "S2", "command", "result", "C1", "C2"])
      // One that waits, failed or is the only one stays.
      expect(sent([...both(), user("msg_a_R3", { type: "compaction", auto: false })])).toEqual(["R2", "S2", "C1", "C2", "R3"])
      expect(sent(both().slice(0, 7))).toEqual(["R1", "S1", "result", "R2", "C1"])
    })

    // By position the older summary would be the last one, and the continuation behind it would bring the old work back.
    test("a continuation the newest summary covers is not owed any more", () => {
      const waiting = user("msg_7_C1", { type: "text", text: "go on", synthetic: true,
        metadata: { compaction_continue: true, compaction_wait_for_prompt: true } })
      const stored = both("msg_2_command").map((msg) => (msg.info.id === waiting.info.id ? waiting : msg))
      expect(owedContinuation(MessageV2.filterCompacted(stored.slice(0, 7).toReversed()))).toBeDefined()
      expect(owedContinuation(MessageV2.filterCompacted(stored.toReversed()))).toBeUndefined()
    })

    test("a replaced summary that stands in the tail without its request is left out", () => {
      expect(read([
        user("msg_1_R1", { type: "compaction", auto: false }),
        user("msg_2_prompt", { type: "text", text: "a prompt" }),
        answer("msg_3_S1", "msg_1_R1", { summary: true }),
        answer("msg_4_answer", "msg_2_prompt"),
        user("msg_5_R2", { type: "compaction", auto: false, tail_start_id: "msg_2_prompt" }),
        answer("msg_6_S2", "msg_5_R2", { summary: true }),
      ])).toEqual(["R2", "S2", "prompt", "answer"])
    })

    test("a newer request that still waits, and its cut-off attempt, stay where they are stored", () => {
      const stored = [...both(), user("msg_a_R3", { type: "compaction", auto: false }), user("msg_b_prompt", { type: "text", text: "a prompt" }),
        answer("msg_c_cut", "msg_a_R3", { summary: true, finish: undefined })]
      expect(read(stored)).toEqual(["R2", "S2", "C1", "C2", "R3", "prompt", "cut"])
    })

    test("the newest summary is told by time, not by where it is read", () => {
      const history = MessageV2.filterCompacted(both("msg_2_command").toReversed())
      expect(history.findLast(({ info }) => info.role === "assistant" && info.summary)?.info.id).toBe(MessageID.make("msg_6_S1"))
      expect(MessageV2.newestSummary(history)?.info.id).toBe(MessageID.make("msg_8_S2"))
    })

    // A machine whose clock is behind can date a summary before its request. The history is not cut there.
    test("a summary stored before its request leaves the history whole", () => {
      expect(read([
        user("msg_1_work", { type: "text", text: "the work" }),
        answer("msg_2_step", "msg_1_work"),
        answer("msg_3_S1", "msg_4_R1", { summary: true }),
        user("msg_4_R1", { type: "compaction", auto: false }),
        user("msg_5_next", { type: "text", text: "next" }),
      ])).toEqual(["work", "step", "S1", "R1", "next"])
    })
  })

  test("a fresh compaction-user newer than the latest summary surfaces in tasks", () => {
    const newCompactionUser: SessionV1.WithParts = {
      info: userInfo(NEW_COMPACTION_USER),
      parts: [
        {
          ...basePart(NEW_COMPACTION_USER, "p1"),
          type: "compaction",
          auto: true,
        },
      ] as SessionV1.Part[],
    }

    const state = MessageV2.latest([
      tailUser,
      overflowAssistant,
      compactionUser,
      summaryAssistant,
      continueUser,
      newCompactionUser,
    ])

    expect(state.finished?.id).toBe(SUMMARY_ASSISTANT)
    expect(state.user?.id).toBe(NEW_COMPACTION_USER)
    expect(state.tasks).toHaveLength(1)
    expect(state.tasks[0]).toMatchObject({ type: "compaction", auto: true })
  })

  test("selects compaction and subtask work after the finished boundary by creation time", () => {
    const finished = {
      ...assistantInfo("msg_z_finished", "msg_parent"),
      time: { created: 200 },
      finish: "stop",
    } as SessionV1.Assistant
    const oldTask: SessionV1.WithParts = {
      info: { ...userInfo("msg_z_old"), time: { created: 100 } },
      parts: [{ ...basePart("msg_z_old", "old"), type: "compaction", auto: true }] as SessionV1.Part[],
    }
    const newTask: SessionV1.WithParts = {
      info: { ...userInfo("msg_a_new"), time: { created: 300 } },
      parts: [
        {
          ...basePart("msg_a_new", "new"),
          type: "subtask",
          prompt: "inspect",
          description: "inspect ordering",
          agent: "general",
        },
      ] as SessionV1.Part[],
    }

    const state = MessageV2.latest([newTask, { info: finished, parts: [] }, oldTask])

    expect(state.tasks).toHaveLength(1)
    expect(state.tasks[0]).toMatchObject({ type: "subtask", prompt: "inspect" })
  })

  const request = (id: string, created: number, auto: boolean, stamped = false): SessionV1.WithParts => ({
    info: { ...userInfo(id), time: { created } },
    parts: [
      { ...basePart(id, "c"), type: "compaction", auto },
      ...(stamped ? [{ ...basePart(id, "s"), type: "text", text: "", ignored: true, synthetic: true, metadata: { compaction_canceled: "stop" } }] : []),
    ] as SessionV1.Part[],
  })
  const step = { info: { ...assistantInfo("msg_a_step", "msg_parent"), time: { created: 100 }, finish: "tool-calls" } as SessionV1.Assistant, parts: [] }

  // A request a person cancelled leaves the others alone: a /compact typed after it, with only the cut-off attempt between, waits.
  for (const auto of [true, false]) {
    test(`a /compact stored after a cancelled ${auto ? "automatic" : "manual"} request and its cut-off attempt waits`, () => {
      const attempt = {
        ...assistantInfo("msg_c_attempt", "msg_b_cancelled"), time: { created: 300 }, summary: true,
        error: new SessionV1.AbortedError({ message: "Aborted", cause: "cancel" }).toObject(),
      } as SessionV1.Assistant
      const state = MessageV2.latest([step, request("msg_b_cancelled", 200, auto, true), { info: attempt, parts: [] }, request("msg_d_typed", 400, false)])
      expect(state.tasks).toEqual([expect.objectContaining({ type: "compaction", auto: false, messageID: "msg_d_typed" })])
    })
  }

  // A summary that kept no tail cuts the history at its /compact. A command stored before the /compact is cut away with it, but
  // the step that ran it, stored later, stays: it is still a subtask's step, and a command stored after the /compact waits.
  // A model step that called the task tool itself has a step-start, and ends the running turn's tasks as before.
  for (const ran of ["the command's own step", "a model step that called the task tool"] as const) {
    test(`after a summary cut away a command, ${ran} ${ran === "the command's own step" ? "leaves the next command waiting" : "is a step of the turn"}`, () => {
      const command = (id: string, created: number): SessionV1.WithParts => ({
        info: { ...userInfo(id), time: { created } },
        parts: [{ ...basePart(id, "t"), type: "subtask", agent: "general", description: "inspect", prompt: "inspect", command: "inspect" }] as SessionV1.Part[],
      })
      const call = { ...basePart("msg_e_ran", "t"), type: "tool", tool: "task", callID: "call_task",
        state: { status: "completed", input: {}, output: "done", title: "inspect", metadata: {}, time: { start: 500, end: 510 } } }
      const ranStep: SessionV1.WithParts = {
        info: { ...assistantInfo("msg_e_ran", "msg_b_first"), time: { created: 500 }, finish: "tool-calls" } as SessionV1.Assistant,
        parts: (ran === "the command's own step" ? [call] : [{ ...basePart("msg_e_ran", "s"), type: "step-start" }, call]) as SessionV1.Part[],
      }
      const summary: SessionV1.WithParts = {
        info: { ...assistantInfo("msg_f_summary", "msg_c_compact"), time: { created: 600 }, summary: true, finish: "stop" } as SessionV1.Assistant,
        parts: [],
      }
      const state = MessageV2.latest([request("msg_c_compact", 300, false), command("msg_d_second", 400), ranStep, summary])
      expect(state.tasks.map((task): string => task.messageID)).toEqual(ran === "the command's own step" ? ["msg_d_second"] : [])
    })
  }

  // Before 507c2e3285 a command's step was stored under the newest user message. While that prompt is in the history it
  // decides: the step counts for the turn, as it did then, or the old command would run a second time.
  test("a command whose step an older engine stored under a later prompt does not run again", () => {
    const state = MessageV2.latest([
      step,
      { info: { ...userInfo("msg_b_command"), time: { created: 200 } },
        parts: [{ ...basePart("msg_b_command", "t"), type: "subtask", agent: "general", description: "inspect", prompt: "inspect", command: "inspect" }] as SessionV1.Part[] },
      { info: { ...userInfo("msg_c_prompt"), time: { created: 300 } }, parts: [{ ...basePart("msg_c_prompt", "x"), type: "text", text: "and then this" }] as SessionV1.Part[] },
      { info: { ...assistantInfo("msg_d_ran", "msg_c_prompt"), time: { created: 400 }, finish: "tool-calls" } as SessionV1.Assistant,
        parts: [{ ...basePart("msg_d_ran", "t"), type: "tool", tool: "task", callID: "call_task",
          state: { status: "completed", input: {}, output: "done", title: "inspect", metadata: {}, time: { start: 400, end: 410 } } }] as SessionV1.Part[] },
    ])
    expect(state.tasks).toEqual([])
  })

  // A step stored under a command is not always the command's own: a model step is stored under the newest input its run
  // sees, which can be a command that has run. The command's own step comes first and has no tool but `task`.
  test("of the steps stored under a command, only the one that ran it answers it", () => {
    const command: SessionV1.WithParts = {
      info: { ...userInfo("msg_b_command"), time: { created: 200 } },
      parts: [{ ...basePart("msg_b_command", "t"), type: "subtask", agent: "general", description: "inspect", prompt: "inspect", command: "inspect" }] as SessionV1.Part[],
    }
    const under = (id: string, created: number, tools: readonly string[], started: boolean): SessionV1.WithParts => ({
      info: { ...assistantInfo(id, "msg_b_command"), time: { created }, finish: "tool-calls" } as SessionV1.Assistant,
      parts: [
        ...(started ? [{ ...basePart(id, "s"), type: "step-start" }] : []),
        ...tools.map((tool, index) => ({ ...basePart(id, `t${index}`), type: "tool", tool, callID: `call_${index}`,
          state: { status: "completed", input: {}, output: "done", title: tool, metadata: {}, time: { start: created, end: created } } })),
      ] as SessionV1.Part[],
    })
    const own = under("msg_c_own", 300, ["task"], false)
    const answers = (step: SessionV1.WithParts, ...others: SessionV1.WithParts[]) => MessageV2.answersSubtask(step, [command, ...others, step])
    expect(answers(own)).toBe(true)
    // Killed before its tool part was stored.
    expect(answers(under("msg_c_own", 300, [], false))).toBe(true)
    expect(answers(under("msg_d_model", 400, ["glob"], true), own)).toBe(false)
    expect(answers(under("msg_d_model", 400, ["task"], true), own)).toBe(false)
    // The session cleaner took its step-start.
    expect(answers(under("msg_d_model", 400, ["glob"], false), own)).toBe(false)
    // Refused before it stored anything.
    expect(answers(under("msg_d_model", 400, [], false), own)).toBe(false)
    // The model step bounds what waits, as any step of the turn does.
    const older: SessionV1.WithParts = { ...command, info: { ...userInfo("msg_a_older"), time: { created: 150 } },
      parts: command.parts.map((part) => ({ ...part, id: PartID.make("prt_older"), messageID: MessageID.make("msg_a_older") })) }
    expect(MessageV2.latest([older, command, own, under("msg_d_model", 400, ["glob"], true)]).tasks).toEqual([])
  })

  // The new engine runs waiting tasks oldest first, so a later task with a final outcome tells one an older engine dropped.
  // What this engine is still going to run must never be taken for that.
  describe("lost tasks", () => {
    const command = (id: string, created: number, prompt = id): SessionV1.WithParts => ({
      info: { ...userInfo(id), time: { created } },
      parts: [{ ...basePart(id, "t"), type: "subtask", agent: "general", description: "inspect", prompt, command: "inspect" }] as SessionV1.Part[],
    })
    const prompt = (id: string, created: number): SessionV1.WithParts => ({
      info: { ...userInfo(id), time: { created } }, parts: [{ ...basePart(id, "x"), type: "text", text: "a prompt" }] as SessionV1.Part[],
    })
    const ran = (id: string, parentID: string, created: number, input: string, finish: string | null = "tool-calls"): SessionV1.WithParts => ({
      info: { ...assistantInfo(id, parentID), time: { created }, finish: finish ?? undefined } as SessionV1.Assistant,
      parts: [{ ...basePart(id, "t"), type: "tool", tool: "task", callID: `call_${id}`, state: {
        status: finish ? "completed" : "running", input: { prompt: input, description: "inspect", subagent_type: "general", command: "inspect" }, time: { start: created } } }] as SessionV1.Part[],
    })
    const summary = (id: string, parentID: string, created: number, end: "finished" | "failed for good" | "cut off"): SessionV1.WithParts => ({
      info: { ...assistantInfo(id, parentID), time: { created }, summary: true, ...(end !== "cut off" && { finish: end === "finished" ? "stop" : "error" }),
        ...(end !== "finished" && { error: new SessionV1.AbortedError({ message: "Aborted", cause: "dispose" }).toObject() }) } as SessionV1.Assistant,
      parts: [],
    })
    const lost = (...msgs: SessionV1.WithParts[]) => MessageV2.lostTasks([step, ...msgs])
      .map(({ message, started, told }): readonly [string, string[], boolean] =>
        [message.info.id, [started ?? []].flat().map((step): string => step.info.id), told])

    test("a task stored before one with a final outcome is lost", () => {
      expect(lost(command("msg_b", 200), command("msg_c", 300), ran("msg_d", "msg_c", 400, "msg_c"))).toEqual([["msg_b", [], true]])
      for (const end of ["finished", "failed for good"] as const)
        expect(lost(command("msg_b", 200), request("msg_c", 300, false), command("msg_d", 350), summary("msg_e", "msg_c", 400, end)))
          .toEqual([["msg_b", [], true]])
      // A /compact a later summary covers, and an automatic one nobody asked for, need no word to the person.
      expect(lost(request("msg_b", 200, false), command("msg_c", 300), request("msg_d", 350, false), ran("msg_e", "msg_c", 400, "msg_c"), summary("msg_f", "msg_d", 500, "finished")))
        .toEqual([["msg_b", [], false]])
      expect(lost(request("msg_b", 200, true), command("msg_c", 300), ran("msg_d", "msg_c", 400, "msg_c"))).toEqual([["msg_b", [], false]])
    })

    test("a command whose step an older engine left under a later prompt was started", () => {
      expect(lost(command("msg_b", 200), prompt("msg_c", 300), ran("msg_d", "msg_c", 400, "msg_b", null))).toEqual([["msg_b", ["msg_d"], true]])
      // It ran to its end: that step bounds the turn, and nothing waits.
      expect(lost(command("msg_b", 200), prompt("msg_c", 300), ran("msg_d", "msg_c", 400, "msg_b"))).toEqual([])
      // A summary moved the prompt away since.
      expect(lost(command("msg_b", 200), request("msg_c", 250, false), ran("msg_d", "msg_gone", 400, "msg_b"), summary("msg_e", "msg_c", 500, "finished")))
        .toEqual([["msg_b", ["msg_d"], true]])
    })

    test("what is stored before the step of a started command is lost with it", () => {
      const started = [command("msg_c", 300), prompt("msg_d", 350), ran("msg_e", "msg_d", 400, "msg_c", null)]
      expect(lost(command("msg_b", 200), ...started)).toEqual([["msg_b", [], true], ["msg_c", ["msg_e"], true]])
      expect(lost(request("msg_b", 200, false), ...started)).toEqual([["msg_b", [], true], ["msg_c", ["msg_e"], true]])
      // Stored while the older engine was about to start the other one: its step hides this one too.
      expect(lost(...started, command("msg_f", 380))).toEqual([["msg_c", ["msg_e"], true], ["msg_f", [], true]])
      // Stored behind that step, it still waits.
      expect(lost(...started, command("msg_f", 500))).toEqual([["msg_c", ["msg_e"], true]])
      // Killed in it a second time, under a newer prompt.
      expect(lost(...started, prompt("msg_f", 500), ran("msg_g", "msg_f", 600, "msg_c", null))).toEqual([["msg_c", ["msg_e", "msg_g"], true]])
    })

    test("what this engine still runs is not lost", () => {
      // Nothing after it is final yet.
      expect(lost(command("msg_b", 200), request("msg_c", 300, false), command("msg_d", 400))).toEqual([])
      expect(lost(command("msg_b", 200), request("msg_c", 300, false), summary("msg_d", "msg_c", 400, "cut off"))).toEqual([])
      // A person's /compact runs on its own once the automatic one that would have served it failed for good.
      expect(lost(request("msg_b", 200, false), request("msg_c", 300, true), summary("msg_d", "msg_c", 400, "failed for good"))).toEqual([])
      expect(lost(request("msg_b", 200, false), request("msg_c", 300, true), summary("msg_d", "msg_c", 400, "finished"))).toEqual([])
      // The same command sent twice around a /compact, whose summary cut the first one away and left its step.
      expect(lost(request("msg_b", 200, false), command("msg_c", 300, "same"), ran("msg_d", "msg_cut_away", 400, "same"), summary("msg_e", "msg_b", 500, "finished"))).toEqual([])
      // Such a step is no sign for what is stored before the second one either, whether it finished or not.
      for (const finish of ["tool-calls", null])
        expect(lost(command("msg_b", 200), command("msg_c", 300, "same"), ran("msg_d", "msg_cut_away", 400, "same", finish))).toEqual([])
      // Its own step, also one that failed.
      expect(lost(command("msg_b", 200), command("msg_c", 300), ran("msg_d", "msg_b", 400, "msg_b"))).toEqual([])
    })
  })

  // Only a person's request stored directly before an automatic one is served by it; the other way round both run.
  test("a /compact directly before an automatic compaction is served by it, and one after it is not", () => {
    const served = MessageV2.latest([step, request("msg_b_typed", 200, false), request("msg_c_auto", 300, true)])
    expect(served.tasks.map((task): string => task.messageID)).toEqual(["msg_c_auto"])
    const both = MessageV2.latest([step, request("msg_b_auto", 200, true), request("msg_c_typed", 300, false)])
    expect(both.tasks.map((task): string => task.messageID)).toEqual(["msg_b_auto", "msg_c_typed"])
  })

  // A compaction request's turn is over only by a summary with a finish, its cancel stamp or an automatic one that served it:
  // a summary that failed without a finish leaves it waiting, as the loop's task list does.
  test("a compaction request is over only by a finished summary, a stamp or being served", () => {
    const summary = (id: string, parentID: string, created: number, extra: Partial<SessionV1.Assistant>) => ({
      info: { ...assistantInfo(id, parentID), time: { created }, summary: true, ...extra } as SessionV1.Assistant, parts: [] })
    const failed = { error: new SessionV1.APIError({ message: "summary refused", isRetryable: false }).toObject() }
    const ended = MessageV2.endedInputs([
      step,
      request("msg_b_failed", 200, false), summary("msg_b_attempt", "msg_b_failed", 210, failed),
      request("msg_c_given_up", 300, false), summary("msg_c_attempt", "msg_c_given_up", 310, { ...failed, finish: "error" }),
      request("msg_d_cancelled", 400, false, true),
      request("msg_e_typed", 500, false), request("msg_f_auto", 510, true), summary("msg_f_summary", "msg_f_auto", 520, { finish: "stop" }),
    ])
    expect(["msg_b_failed", "msg_c_given_up", "msg_d_cancelled", "msg_e_typed", "msg_f_auto"].filter((id) => ended.has(id)))
      .toEqual(["msg_c_given_up", "msg_d_cancelled", "msg_e_typed", "msg_f_auto"])
  })

  // The step that ran a command settles it, but a model step can be stored under the command after that: the turn that read the
  // command's result, which is still open while it asks for more.
  test("a command is over by the step that ran it, not by a model step under it that asks for more", () => {
    const command: SessionV1.WithParts = {
      info: { ...userInfo("msg_b_command"), time: { created: 200 } },
      parts: [{ ...basePart("msg_b_command", "t"), type: "subtask", agent: "general", description: "inspect", prompt: "inspect", command: "inspect" }] as SessionV1.Part[],
    }
    const under = (id: string, created: number, tool: string, started: boolean): SessionV1.WithParts => ({
      info: { ...assistantInfo(id, "msg_b_command"), time: { created }, finish: "tool-calls" } as SessionV1.Assistant,
      parts: [
        ...(started ? [{ ...basePart(id, "s"), type: "step-start" }] : []),
        { ...basePart(id, "t"), type: "tool", tool, callID: `call_${id}`,
          state: { status: "completed", input: {}, output: "done", title: tool, metadata: {}, time: { start: created, end: created } } },
      ] as SessionV1.Part[],
    })
    const own = under("msg_c_own", 300, "task", false)
    expect([...MessageV2.endedInputs([step, command, own])]).toEqual(["msg_b_command"])
    expect([...MessageV2.endedInputs([step, command, own, under("msg_d_model", 400, "glob", true)])]).toEqual([])
    const answered = { ...assistantInfo("msg_d_model", "msg_b_command"), time: { created: 400 }, finish: "stop" } as SessionV1.Assistant
    expect([...MessageV2.endedInputs([step, command, own, { info: answered, parts: [] }])]).toEqual(["msg_b_command"])
  })
})

describe("session.message-v2.answered", () => {
  const at = <T extends SessionV1.Info>(info: T, created: number): SessionV1.WithParts => ({
    info: { ...info, time: { ...info.time, created } },
    parts: [],
  })

  test("a prompt held behind an older prompt's turn is unanswered even though it is older than that turn's steps", () => {
    const history = [
      at(userInfo("msg_running"), 1),
      at(userInfo("msg_held"), 2),
      at(assistantInfo("msg_step1", "msg_running"), 3),
      at(assistantInfo("msg_step2", "msg_running"), 4),
    ]
    expect(MessageV2.answered(history, "msg_held")).toBe(false)
    expect(MessageV2.answered(history, "msg_running")).toBe(true)
  })

  test("a prompt read together with a newer one is answered", () => {
    const history = [
      at(userInfo("msg_older"), 1),
      at(userInfo("msg_newer"), 2),
      at(assistantInfo("msg_reply", "msg_newer"), 3),
    ]
    expect(MessageV2.answered(history, "msg_older")).toBe(true)
  })

  test("a prompt compacted out of the history is answered", () => {
    expect(MessageV2.answered([at(userInfo("msg_other"), 1)], "msg_gone")).toBe(true)
  })

  for (const finish of ["stop", undefined]) {
    test(`a ${finish ? "published" : "unfinished"} summary ${finish ? "answers" : "does not answer"} a prompt before it`, () => {
      const summary = { ...assistantInfo("msg_summary", "msg_marker"), summary: true, finish }
      const history = [
        at(userInfo("msg_marker"), 1),
        at(userInfo("msg_summarized"), 2),
        at(summary, 3),
        at(userInfo("msg_after"), 4),
      ]
      expect(MessageV2.answered(history, "msg_summarized")).toBe(finish !== undefined)
      expect(MessageV2.answered(history, "msg_after")).toBe(false)
    })
  }

  test("a reply whose parent is outside the history answers everything older than itself", () => {
    const history = [at(userInfo("msg_prompt"), 1), at(assistantInfo("msg_reply", "msg_compacted"), 2)]
    expect(MessageV2.answered(history, "msg_prompt")).toBe(true)
  })
})
