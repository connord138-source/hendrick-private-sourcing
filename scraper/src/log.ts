import { appendFileSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import { easternDate } from './schedule'

export type Log = (msg: string) => void

/** Logs to the console and, when `logDir` is set, to logDir/scraper-YYYY-MM-DD.log (Eastern date). */
export function createLogger(logDir: string | null, now: () => Date = () => new Date()): Log {
  if (logDir) mkdirSync(logDir, { recursive: true })
  return (msg) => {
    const at = now()
    const line = `${at.toISOString()} ${msg}`
    console.log(line)
    if (!logDir) return
    try {
      appendFileSync(path.join(logDir, `scraper-${easternDate(at)}.log`), line + '\n')
    } catch (e) {
      console.error(`log: could not write the log file: ${e instanceof Error ? e.message : e}`)
    }
  }
}
