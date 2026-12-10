export * as ConfigSecret from "./secret.js"

import { spawn } from "node:child_process"
import { userInfo } from "node:os"
import { delimiter, isAbsolute, join } from "node:path"
import { Context, Effect, Option } from "effect"

const SECRET_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}(?![\s\S])/
const SECRET_REFERENCE = /^\{secret:([^{}]*)\}(?![\s\S])/
const MAX_STDOUT_BYTES = 1024 * 1024
const RESOLVER_TIMEOUT_MS = 10_000

export function isSecretReference(value: string): boolean {
  return SECRET_REFERENCE.test(value)
}

export function secretName(value: string): string | undefined {
  const name = SECRET_REFERENCE.exec(value)?.[1]
  return name !== undefined && SECRET_NAME.test(name) ? name : undefined
}

type SecretReferenceReason = "invalid" | "not-found" | "unavailable"

export class SecretReferenceError extends Error {
  override readonly name = "SecretReferenceError"

  constructor(
    readonly path: string,
    readonly reason: SecretReferenceReason,
  ) {
    super(`Secret reference at ${JSON.stringify(path)}: ${reason}`)
  }
}

export const resolveSecret = createSecretResolver()

export class Resolver extends Context.Service<Resolver, typeof resolveSecret>()("@opencode/ConfigSecretResolver") {}

export const service = Effect.serviceOption(Resolver).pipe(Effect.map(Option.getOrElse(() => resolveSecret)))

export function resolveValue(resolve: typeof resolveSecret, value: string, key: string) {
  return Effect.tryPromise({
    try: (signal) => {
      const name = secretName(value)
      if (!name) throw new SecretReferenceError(key, "invalid")
      return resolve(name, key, signal)
    },
    catch: (error) => (error instanceof SecretReferenceError ? error : new SecretReferenceError(key, "unavailable")),
  })
}

/** @internal The real resolver always takes its home from the OS account. */
export function createSecretResolver(options?: { readonly home: string; readonly timeoutMs?: number }) {
  return async (name: string, keyPath: string, signal?: AbortSignal): Promise<string> => {
    if (!SECRET_NAME.test(name)) throw new SecretReferenceError(keyPath, "invalid")
    if (signal?.aborted) throw new SecretReferenceError(keyPath, "unavailable")

    const output = await new Promise<Buffer>((resolve, reject) => {
      const home = options?.home ?? userInfo().homedir
      if (!isAbsolute(home)) throw new SecretReferenceError(keyPath, "unavailable")

      // Preserve backend discovery, but never let a PATH entry resolve against cwd.
      const path = process.env.PATH?.split(delimiter).filter(isAbsolute).join(delimiter)
      const child = spawn(join(home, ".local/bin/vibeterm-config-secret-resolve"), [name], {
        cwd: home,
        env: { ...process.env, HOME: home, PATH: path || "/usr/bin:/bin" },
        shell: false,
        stdio: ["ignore", "pipe", "ignore"],
      })
      const chunks: Buffer[] = []
      let size = 0
      let failure: SecretReferenceReason | undefined

      const stop = (reason: SecretReferenceReason) => {
        if (failure !== undefined) return
        failure = reason
        chunks.length = 0
        if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL")
        // An inherited stdout descriptor must not delay close after termination.
        child.stdout.destroy()
      }
      const unavailable = () => stop("unavailable")
      const timer = setTimeout(unavailable, options?.timeoutMs ?? RESOLVER_TIMEOUT_MS)

      child.on("error", unavailable)
      child.stdout.on("error", unavailable)
      child.stdout.on("data", (chunk: Buffer) => {
        if (failure !== undefined) return
        size += chunk.length
        if (size > MAX_STDOUT_BYTES) return stop("invalid")
        chunks.push(chunk)
      })
      // Close follows both child exit (reaping) and completion of stdout.
      child.once("close", (code) => {
        clearTimeout(timer)
        signal?.removeEventListener("abort", unavailable)
        if (failure !== undefined) return reject(new SecretReferenceError(keyPath, failure))
        if (code === 0) return resolve(Buffer.concat(chunks, size))
        const reason = code === 3 ? "not-found" : code === 2 || code === 5 ? "invalid" : "unavailable"
        reject(new SecretReferenceError(keyPath, reason))
      })
      signal?.addEventListener("abort", unavailable, { once: true })
    }).catch((error: unknown) => {
      if (error instanceof SecretReferenceError) throw error
      throw new SecretReferenceError(keyPath, "unavailable")
    })

    try {
      return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(output)
    } catch (error) {
      if (error instanceof TypeError) throw new SecretReferenceError(keyPath, "invalid")
      throw new SecretReferenceError(keyPath, "unavailable")
    }
  }
}
