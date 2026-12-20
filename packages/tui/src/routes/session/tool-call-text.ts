import type { ToolPart } from "@opencode-ai/sdk/v2"
import { webSearchProviderLabel } from "../../util/tool-display"
import { inlineToolInput } from "../../util/tool-input"

export function toolCallText(part: ToolPart, formatPath: (input?: string) => string) {
  const input = part.state.input ?? {}
  const text = (key: string) => (typeof input[key] === "string" ? input[key] : undefined)
  const file = () => formatPath(text("filePath"))
  const directory = () => (text("path") ? ` in ${formatPath(text("path"))}` : "")
  const metadata = part.state.status === "pending" ? undefined : part.state.metadata
  switch (part.tool) {
    case "webfetch":
      return text("url") ? `WebFetch ${text("url")}` : undefined
    case "websearch":
      return text("query") ? `${webSearchProviderLabel(metadata?.provider)} "${text("query")}"` : undefined
    case "read":
      return text("filePath") ? `Read ${file()} ${inlineToolInput(input, ["filePath"])}` : undefined
    case "glob":
      return text("pattern") ? `Glob "${text("pattern")}"${directory()}` : undefined
    case "grep":
      return text("pattern") ? `Grep "${text("pattern")}"${directory()}` : undefined
    case "skill":
      return text("name") ? `Skill "${text("name")}"` : undefined
    case "edit": {
      if (typeof metadata?.diff === "string") return `← Edit ${file()}`
      return text("filePath") ? `Edit ${file()} ${inlineToolInput({ replaceAll: input.replaceAll })}` : undefined
    }
    case "write": {
      if (metadata?.diagnostics !== undefined) return `# Wrote ${file()}`
      if (part.state.status === "running" && text("content")) return `# Writing ${file()}`
      return text("filePath") ? `Write ${file()}` : undefined
    }
    case "bash": {
      if (typeof metadata?.output !== "string" || !text("workdir") || text("workdir") === ".") return
      const location = formatPath(text("workdir"))
      if (location !== ".") return `# Running in ${location}`
    }
  }
}
