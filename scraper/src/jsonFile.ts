import { existsSync, mkdirSync, renameSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

/** Parsed JSON from `file`; `fallback` when missing. A corrupt file is renamed aside (file.bad-<time>) and `fallback` returned. */
export function readJson<T>(file: string, fallback: T, log: (msg: string) => void = () => {}): T {
  if (!existsSync(file)) return fallback
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as T
  } catch (e) {
    const aside = `${file}.bad-${Date.now()}`
    log(`${path.basename(file)} is unreadable (${e instanceof Error ? e.message : e}); moved to ${aside}`)
    try {
      renameSync(file, aside)
    } catch {
      // Leave it; it will be overwritten on the next write.
    }
    return fallback
  }
}

/** Write JSON through a temp file and rename, so a crash never leaves half a file. */
export function writeJson(file: string, value: unknown): void {
  mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.tmp`
  writeFileSync(tmp, JSON.stringify(value))
  renameSync(tmp, file)
}
