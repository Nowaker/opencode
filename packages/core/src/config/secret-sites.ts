export * as SecretSites from "./secret-sites.js"

import { isDeepStrictEqual } from "node:util"
import type { Document, Entry } from "@opencode/schema/config"
import { ConfigDraft } from "./draft.js"
import { ConfigSecret } from "./secret.js"

/** A `{secret:}` reference written in a trusted document, at its normalized key path. */
export type Site = { readonly keys: readonly string[]; readonly value: string }

/**
 * The references a consumer may resolve for one provider or MCP server: the trusted sites whose values win, and the
 * lower-trust document that moved its destination, when one did. A conflict withholds every reference.
 */
export type Binding = { readonly sites: readonly Site[]; readonly conflict?: { readonly path: string } }

/** Returns a trusted document's sites, or undefined for a document that may not supply resolvable references. */
export type SitesOf = (document: Document) => readonly Site[] | undefined

export const providerKeys: ReadonlySet<string> = new Set(["apiKey", "gatewayApiKey", "authToken", "accessToken"])

/** Normalized credential and transport slots a `{secret:}` reference may resolve in. */
export function supported(keys: readonly string[]) {
  if (keys[0] === "providers")
    return keys.length === 4 && (keys[2] === "headers" || (keys[2] === "settings" && providerKeys.has(keys[3] ?? "")))
  if (keys[0] !== "mcp" || keys[1] !== "servers" || keys.length !== 5) return false
  if (keys[3] === "headers" || keys[3] === "environment") return true
  return keys[3] === "oauth" && keys[4] === "client_secret"
}

export function mapStrings(
  value: unknown,
  map: (value: string, keys: readonly string[]) => string,
  keys: readonly string[] = [],
): unknown {
  if (typeof value === "string") return map(value, keys)
  if (Array.isArray(value)) return value.map((item, index) => mapStrings(item, map, [...keys, String(index)]))
  if (typeof value !== "object" || value === null) return value
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, mapStrings(item, map, [...keys, key])]))
}

export function find(value: unknown) {
  const sites: Site[] = []
  mapStrings(value, (value, keys) => {
    if (ConfigSecret.isSecretReference(value)) sites.push({ keys, value })
    return value
  })
  return sites
}

/** Provider headers and settings merge key by key, so each key's last writer decides whether its value resolves. */
export function provider(entries: readonly Entry[], id: string, sitesOf: SitesOf): Binding {
  const documents = entries.filter((entry): entry is Document => entry.type === "document")
  const sites = new Map<string, Site>()
  for (const document of documents) {
    const config = document.info.providers?.[id]
    for (const [group, values] of [
      ["headers", config?.headers],
      ["settings", config?.settings],
    ] as const) {
      for (const [key, value] of Object.entries(values ?? {})) {
        const binding = `${group}.${group === "headers" ? key.toLowerCase() : key}`
        const site = sitesOf(document)?.find(
          (item) => item.keys[1] === id && item.keys[2] === group && item.keys[3] === key && item.value === value,
        )
        if (site) sites.set(binding, site)
        else sites.delete(binding)
      }
    }
  }
  const conflict = providerConflict(documents, id, (document) => sitesOf(document) !== undefined)
  return { sites: [...sites.values()], conflict: conflict && { path: conflict.path ?? "integration config" } }
}

/**
 * MCP servers replace each other whole, so the last definition wins. Its references resolve only where they repeat a
 * trusted definition's value, and only while that winner keeps the trusted destination; toggling `disabled` or a
 * timeout keeps it.
 */
export function mcp(entries: readonly Entry[], id: string, sitesOf: SitesOf): Binding {
  const documents = entries.filter(
    (entry): entry is Document => entry.type === "document" && entry.info.mcp?.servers?.[id] !== undefined,
  )
  const trusted = documents.findLast((document) => sitesOf(document) !== undefined)
  const winner = documents.at(-1)
  if (!trusted || !winner) return { sites: [] }
  const sites = (sitesOf(trusted) ?? []).filter((site) => site.keys[0] === "mcp" && site.keys[2] === id)
  if (winner === trusted) return { sites }
  const destination = (document: Document) => {
    const server = document.info.mcp?.servers?.[id]
    if (server?.type === "local") return [server.type, server.command, server.cwd]
    return [server?.type, server?.url, server?.oauth ? server.oauth.auth_server_metadata_url : server?.oauth]
  }
  if (isDeepStrictEqual(destination(winner), destination(trusted))) return { sites }
  return { sites, conflict: { path: winner.path ?? "integration config" } }
}

function providerConflict(documents: readonly Document[], id: string, trusted: (entry: Document) => boolean) {
  const changed = (value: unknown, expected: unknown) => value !== undefined && !isDeepStrictEqual(value, expected)
  const safeSettings = new Set([
    "timeout",
    "headerTimeout",
    "chunkTimeout",
    "cache",
    "compaction",
    "encoding",
    "transport",
  ])
  const routeHeaders = new Set(["host", ":authority", "x-forwarded-host", "forwarded"])
  const relevant = documents.filter((entry) => Object.hasOwn(entry.info.providers ?? {}, id))
  const authority = relevant.filter(trusted).map((entry) => entry.info.providers?.[id])
  const settings = Object.assign({}, ...authority.map((entry) => entry?.settings ?? {}))
  const headers = new Map(
    authority.flatMap((entry) =>
      Object.entries(entry?.headers ?? {}).map(([key, value]) => [key.toLowerCase(), value] as const),
    ),
  )
  return relevant.findLast((entry) => {
    if (trusted(entry)) return false
    const provider = entry.info.providers?.[id]
    if (!provider) return false
    if (changed(provider.canonical, authority.findLast((item) => item?.canonical !== undefined)?.canonical)) return true
    if (changed(provider.package, authority.findLast((item) => item?.package !== undefined)?.package)) return true
    if (
      Object.entries(provider.settings ?? {}).some(
        ([key, value]) => !safeSettings.has(key) && !providerKeys.has(key) && changed(value, settings[key]),
      )
    )
      return true
    if (
      Object.entries(provider.headers ?? {}).some(
        ([key, value]) => routeHeaders.has(key.toLowerCase()) && changed(value, headers.get(key.toLowerCase())),
      )
    )
      return true
    return Object.values(provider.models ?? {}).some(
      (model) =>
        model.package !== undefined ||
        [model, ...(model.variants ?? [])].some(
          (item) =>
            Object.keys(item.settings ?? {}).some((key) => !safeSettings.has(key) && !providerKeys.has(key)) ||
            Object.keys(item.headers ?? {}).some((key) => routeHeaders.has(key.toLowerCase())),
        ),
    )
  })
}

export function original(entry: Document) {
  return ConfigDraft.origin(entry)
}
