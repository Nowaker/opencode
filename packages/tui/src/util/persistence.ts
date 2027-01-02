import path from "path"
import { readFileSync, statSync } from "fs"
import { appendFile, mkdir, rename, rm } from "fs/promises"

export function readText(filePath: string) {
  return Bun.file(filePath).text()
}

export function readJson<T>(filePath: string) {
  return Bun.file(filePath).json() as Promise<T>
}

const SMALL_JSON_BYTES = 1024 * 1024

/**
 * For a small file the first frame needs, read on the thread that draws it. `value` is undefined when the file is
 * missing or damaged; the result is undefined for one that could hold the thread up, which is left to `readJson`.
 */
export function readSmallJsonSync(filePath: string): { value: unknown } | undefined {
  try {
    const file = statSync(filePath)
    if (!file.isFile() || file.size > SMALL_JSON_BYTES) return undefined
    return { value: JSON.parse(readFileSync(filePath, "utf8")) }
  } catch {
    return { value: undefined }
  }
}

export async function writeText(filePath: string, content: string) {
  await mkdir(path.dirname(filePath), { recursive: true })
  await Bun.write(filePath, content)
}

export async function appendText(filePath: string, content: string) {
  await mkdir(path.dirname(filePath), { recursive: true })
  await appendFile(filePath, content)
}

export function writeJsonAtomic(filePath: string, value: unknown) {
  return writeTextAtomic(filePath, JSON.stringify(value))
}

/** Another process reads the old content or the new, never a part of it. */
export async function writeTextAtomic(filePath: string, content: string) {
  await mkdir(path.dirname(filePath), { recursive: true })
  const temporary = `${filePath}.${process.pid}.${crypto.randomUUID()}.tmp`
  await Bun.write(temporary, content).catch(async (error) => {
    await rm(temporary, { force: true }).catch(() => undefined)
    throw error
  })
  await rename(temporary, filePath).catch(async (error) => {
    await rm(temporary, { force: true }).catch(() => undefined)
    throw error
  })
}
