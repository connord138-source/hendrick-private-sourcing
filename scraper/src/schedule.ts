import type { SourceName } from './sources'

const MIN = 60_000
const TZ = 'America/New_York'
/** Facebook runs only in [07:00, 23:00) Eastern. */
const FB_START_HOUR = 7
const FB_END_HOUR = 23

const formatter = new Intl.DateTimeFormat('en-US', {
  timeZone: TZ, hourCycle: 'h23',
  year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
})

type Parts = { year: number; month: number; day: number; hour: number; minute: number; second: number }

/** Wall-clock time in America/New_York (DST-correct, from the platform's time zone data). */
export function easternParts(at: Date): Parts {
  const p = Object.fromEntries(formatter.formatToParts(at).map((x) => [x.type, Number(x.value)]))
  return { year: p.year, month: p.month, day: p.day, hour: p.hour, minute: p.minute, second: p.second }
}

/** YYYY-MM-DD in Eastern time. */
export function easternDate(at: Date): string {
  const p = easternParts(at)
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`
}

/** Eastern minus UTC, in ms, at the instant `ms`. */
function offsetAt(ms: number): number {
  const p = easternParts(new Date(ms))
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(ms / 1000) * 1000
}

/** The instant of an Eastern wall-clock time. */
function easternToUtc(year: number, month: number, day: number, hour: number): number {
  const wall = Date.UTC(year, month - 1, day, hour)
  const first = wall - offsetAt(wall)
  const second = wall - offsetAt(first)
  return second
}

export function inFacebookWindow(at: Date): boolean {
  const { hour } = easternParts(at)
  return hour >= FB_START_HOUR && hour < FB_END_HOUR
}

/** May this source run now? Craigslist any time; Facebook inside its window. */
export function mayRunNow(source: SourceName, at: Date): boolean {
  return source === 'craigslist' || inFacebookWindow(at)
}

/** The next 07:00 Eastern after `now`. */
function nextWindowStart(now: Date): number {
  const p = easternParts(now)
  const day = new Date(Date.UTC(p.year, p.month - 1, p.day + (p.hour < FB_START_HOUR ? 0 : 1)))
  return easternToUtc(day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate(), FB_START_HOUR)
}

/**
 * How long to wait before this source's next run.
 * Facebook: 30–60 min while inside [07:00, 23:00) Eastern; a run that would land outside it waits
 * instead until the next 07:00 plus 0–20 min. Craigslist: 20 min ± 2, any time.
 */
export function nextRunDelayMs(source: SourceName, now: Date, rand: () => number): number {
  if (source === 'craigslist') return Math.round(20 * MIN + (rand() * 4 - 2) * MIN)
  const t = now.getTime()
  if (inFacebookWindow(now)) {
    const delay = Math.round(30 * MIN + rand() * 30 * MIN)
    if (inFacebookWindow(new Date(t + delay))) return delay
  }
  return nextWindowStart(now) - t + Math.round(rand() * 20 * MIN)
}

/** Craigslist after a block: 2 h after the first, doubling per consecutive block, at most 12 h. */
export function blockedBackoffMs(consecutiveBlocks: number): number {
  return Math.min(120 * MIN * 2 ** Math.max(0, consecutiveBlocks - 1), 12 * 60 * MIN)
}
