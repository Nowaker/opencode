export * as ConfigSecrets from "./secret"

import { isDeepStrictEqual } from "node:util"
import { visit } from "jsonc-parser"
import { isSecretReference, SecretReferenceError, secretName } from "@opencode-ai/core/config/secret"
import type { ConfigV1 } from "@opencode-ai/core/v1/config/config"
import { isRecord } from "@/util/record"

type KeyPath = readonly (string | number)[]
type Scope = "untrusted" | "operator" | "tui"
export type Reference = {
  readonly path: KeyPath
  readonly spelling: string
  readonly name: string
  readonly location: string
}
export type References = ReadonlyMap<string, Reference>
export type ProviderReference = Pick<Reference, "path" | "spelling">
export type Override = { readonly source: string; readonly key: string }

type RoutingConfig = Pick<ConfigV1.Info, "provider" | "mcp">
type Overlay = { readonly config: RoutingConfig; readonly source: string }

const providerOptions = new Set(["apiKey", "authToken", "accessKeyId", "secretAccessKey", "sessionToken", "apiToken"])
const providerTuning = new Set(["timeout", "headerTimeout", "chunkTimeout", "setCacheKey"])

function referencePath(path: KeyPath, scope: Scope): KeyPath | undefined {
  if (scope === "untrusted") return
  if (scope === "tui") {
    const keys = path[0] === "tui" ? path.slice(1) : path
    if (keys[0] === "plugin" && typeof keys[1] === "number" && keys[2] === 1 && keys.length > 3) return keys
    return
  }
  if (path[0] === "provider") {
    if (path[2] === "options") {
      if (path.length === 4 && (path[3] === "baseURL" || providerOptions.has(String(path[3])))) return path
      if (path.length === 5 && path[3] === "headers") return path
    }
    if (path.length === 6 && path[2] === "models" && path[4] === "headers") return path
  }
  if (path[0] === "mcp") {
    const nested = path[1] === "servers" ? [[path[0], ...path.slice(2)]] : []
    for (const candidate of [path, ...nested]) {
      if (candidate.length !== 4) continue
      if (candidate[2] === "headers" || candidate[2] === "environment") return candidate
      if (candidate[2] === "oauth" && (candidate[3] === "clientSecret" || candidate[3] === "client_secret"))
        return [...candidate.slice(0, 3), "clientSecret"]
    }
  }
}

export function prepare(text: string, source: string, scope: Scope) {
  const references = new Map<string, Reference>()
  let marked = ""
  let cursor = 0
  visit(text, {
    onLiteralValue(value: unknown, offset, length, _line, _column, keys) {
      if (typeof value !== "string" || !isSecretReference(value)) return
      const original = keys()
      const location = `${source}#${original.join(".")}`
      const name = secretName(value)
      const path = referencePath(original, scope)
      if (!name || !path) throw new SecretReferenceError(location, "invalid")
      // The opaque placeholder is valid JSON and cannot be authored by an env
      // or file expansion. Only placeholders registered for this load resolve.
      const marker = `opencode-secret-${crypto.randomUUID()}`
      references.set(marker, { path, spelling: value, name, location })
      marked += text.slice(cursor, offset) + JSON.stringify(marker)
      cursor = offset + length
    },
  }, { allowTrailingComma: true })
  return { text: marked + text.slice(cursor), references }
}

function at(value: unknown, key: string | number): unknown {
  if (Array.isArray(value) && typeof key === "number") return value[key]
  if (isRecord(value) && Object.hasOwn(value, key)) return value[String(key)]
}

export function checkPaths(value: unknown, references: References) {
  walk(value, [], (item, path) => {
    const ref = references.get(item)
    if (ref && !isDeepStrictEqual(ref.path, path)) throw new SecretReferenceError(ref.location, "invalid")
    return item
  })
}

function walk(value: unknown, path: KeyPath, replace: (item: string, path: KeyPath) => string | undefined): unknown {
  if (typeof value === "string") return replace(value, path)
  if (Array.isArray(value)) return value.map((item, index) => walk(item, [...path, index], replace))
  if (!isRecord(value)) return value
  return Object.fromEntries(Object.entries(value).flatMap(([key, item]) => {
    const next = walk(item, [...path, key], replace)
    return next === undefined ? [] : [[key, next]]
  }))
}

export function inspect<T>(value: T, references: References): T {
  if (!references.size) return value
  return walk(value, [], (item) => references.get(item)?.spelling ?? item) as T
}

export function plan<T>(value: T, references: References, blocked: (path: KeyPath) => boolean = () => false) {
  const live = new Map<string, Reference>()
  const providers = new Map<string, ProviderReference[]>()
  const runtime = !references.size ? value : walk(value, [], (item, path) => {
    const ref = references.get(item)
    if (!ref) return item
    if (blocked(path)) return undefined
    live.set(item, ref)
    if (path[0] === "provider" && typeof path[1] === "string") {
      const entries = providers.get(path[1]) ?? []
      entries.push({ path: path.slice(2), spelling: ref.spelling })
      providers.set(path[1], entries)
    }
    return item
  }) as T
  return { runtime, live, providers }
}

export async function materialize<T>(value: T, references: References, input: {
  readonly resolve: (name: string, keyPath: string, signal?: AbortSignal) => Promise<string>
  readonly signal: AbortSignal
  readonly onFailure?: (failure: SecretReferenceError, ref: Reference) => void
}): Promise<T> {
  if (!references.size) return value
  const values = new Map<string, string | undefined>()
  const failedDestinations = new Set<string>()
  const isProviderURL = (ref: Reference) =>
    ref.path[0] === "provider" && ref.path[2] === "options" && ref.path[3] === "baseURL"
  const ordered = [...references].sort((a, b) => Number(isProviderURL(b[1])) - Number(isProviderURL(a[1])))
  for (const [marker, ref] of ordered) {
    const provider = ref.path[0] === "provider" ? String(ref.path[1]) : undefined
    if (provider !== undefined && failedDestinations.has(provider)) {
      values.set(marker, undefined)
      continue
    }
    try {
      values.set(marker, await input.resolve(ref.name, ref.location, input.signal))
    } catch (error) {
      if (!(error instanceof SecretReferenceError) || input.signal.aborted || !input.onFailure) throw error
      input.onFailure(error, ref)
      if (provider !== undefined && isProviderURL(ref)) failedDestinations.add(provider)
      values.set(marker, undefined)
    }
  }
  return walk(value, [], (item) => values.has(item) ? values.get(item) : item) as T
}

function routes(value: unknown, kind: "provider" | "mcp"): KeyPath[] {
  if (!isRecord(value)) return []
  if (kind === "mcp")
    return ["type", "url", "command", "cwd", "environment", "headers", "oauth"].flatMap((key) =>
      Object.hasOwn(value, key) ? [[key]] : [],
    )
  return Object.keys(value).flatMap((key): KeyPath[] => {
    if (["name", "whitelist", "blacklist"].includes(key)) return []
    const entry = value[key]
    if (key === "options" && isRecord(entry))
      return Object.keys(entry).flatMap((option) =>
        providerOptions.has(option) || providerTuning.has(option) ? [] : [[key, option]],
      )
    if (key === "models" && isRecord(entry))
      return Object.entries(entry).flatMap(([id, model]) =>
        ["id", "provider", "options", "headers", "variants"].flatMap((field) =>
          at(model, field) === undefined ? [] : [[key, id, field]],
        ),
      )
    return [[key]]
  })
}

export function routeOverrides(trusted: RoutingConfig, merged: RoutingConfig, overlays: readonly Overlay[]) {
  function detect(kind: "provider" | "mcp") {
    const result = new Map<string, Override>()
    for (const id of Object.keys(merged[kind] ?? {})) {
      const baseline = at(trusted[kind], id)
      const current = at(merged[kind], id)
      for (const path of [...routes(current, kind), ...routes(baseline, kind)]) {
        const read = (value: unknown) => path.reduce<unknown>(at, value)
        if (isDeepStrictEqual(read(current), read(baseline))) continue
        const found = overlays.findLast((overlay) => read(at(overlay.config[kind], id)) !== undefined)
        if (!found) continue
        result.set(id, { source: found.source, key: path.join(".") })
        break
      }
    }
    return result
  }
  return { provider: detect("provider"), mcp: detect("mcp") }
}
